use crate::{gguf, gmodel, hw, json, model, pool, tokenizer};
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

pub const TAPS: [usize; 4] = [15, 23, 31, 37];
pub const MAGIC: &[u8; 4] = b"LTD1";

pub fn build(tok: &tokenizer::Tokenizer, msgs: &[(String, String)]) -> Result<(Vec<u32>, Vec<u8>), String> {
    let sp = |t: &str| tok.special(t).ok_or(format!("vocabulary has no {t}"));
    let (start, end, think, think_end) = (sp("<|im_start|>")?, sp("<|im_end|>")?, sp("<think>")?, sp("</think>")?);
    let mut ids = vec![start];
    ids.extend(tok.encode("system\nReasoning effort is set to off."));
    ids.push(end);
    ids.extend(tok.encode("\n"));
    let mut mask = vec![0u8; ids.len()];
    for (role, content) in msgs {
        match role.as_str() {
            "system" | "user" => {
                let mut part = vec![start];
                part.extend(tok.encode(&format!("{role}\n{content}")));
                part.push(end);
                part.extend(tok.encode("\n"));
                mask.extend(std::iter::repeat(0).take(part.len()));
                ids.extend(part);
            }
            "assistant" => {
                let mut head = vec![start];
                head.extend(tok.encode("assistant\n"));
                head.push(think);
                head.push(think_end);
                mask.extend(std::iter::repeat(0).take(head.len()));
                ids.extend(head);
                let mut body = tok.encode(content.trim());
                body.push(end);
                mask.extend(std::iter::repeat(1).take(body.len()));
                ids.extend(body);
                let nl = tok.encode("\n");
                mask.extend(std::iter::repeat(0).take(nl.len()));
                ids.extend(nl);
            }
            _ => {}
        }
    }
    Ok((ids, mask))
}

fn messages(line: &str) -> Option<Vec<(String, String)>> {
    let j = json::parse(line).ok()?;
    let arr = j.get("messages")?.as_arr()?;
    let v: Vec<(String, String)> = arr.iter().filter_map(|m| Some((m.str_of("role")?.to_string(), m.str_of("content")?.to_string()))).collect();
    (!v.is_empty()).then_some(v)
}

fn count_records(path: &Path, ntap: usize, h: usize) -> usize {
    let Ok(mut f) = std::fs::File::open(path) else { return 0 };
    use std::io::{Read, Seek, SeekFrom};
    let mut head = [0u8; 16 + 4 * TAPS.len()];
    if f.read_exact(&mut head).is_err() {
        return 0;
    }
    let mut n = 0;
    loop {
        let mut b = [0u8; 4];
        if f.read_exact(&mut b).is_err() {
            return n;
        }
        let len = u32::from_le_bytes(b) as u64;
        let rec = len * (4 + 4 + 1) + len * ntap as u64 * (4 + h as u64);
        if f.seek(SeekFrom::Current(rec as i64)).is_err() {
            return n;
        }
        n += 1;
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    let (Some(path), Some(corpus), Some(out_dir)) = (args.first(), args.get(1), args.get(2)) else {
        return Err("usage: lmx-engine turbo-data <first-shard.gguf> <corpus.jsonl> <out-dir> [max-conversations] [max-tokens]".into());
    };
    let max_convs: usize = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(usize::MAX);
    let max_len: usize = args.get(4).and_then(|s| s.parse().ok()).unwrap_or(2048);
    let threads = (crate::compute_threads() / 2).max(1);
    pool::init(threads);
    crate::os::below_normal_process();
    let duty: f64 = std::env::var("LMX_DUTY").ok().and_then(|v| v.parse().ok()).unwrap_or(0.6f64).clamp(0.1, 1.0);
    let tok = tokenizer::Tokenizer::from_gguf(&gguf::Gguf::open(path)?)?;
    let model = Arc::new(model::Model::load(Path::new(path), threads)?);
    let h = model.cfg.hidden;
    let probe = hw::probe();
    let (gi, budget) = probe.primary_gpu().filter(|g| g.discrete).map(|g| (g.index, g.usable_vram_bytes())).ok_or("no discrete GPU")?;
    let mut g = gmodel::GpuModel::load(Arc::clone(&model), gi, max_len + 64, budget, false, true)?;
    g.enable_taps(&TAPS)?;
    g.datagen_mode(true);
    std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let stem = Path::new(corpus).file_stem().and_then(|s| s.to_str()).unwrap_or("corpus").to_string();
    let out_path = PathBuf::from(out_dir).join(format!("{stem}.ltd"));
    let done = count_records(&out_path, TAPS.len(), h);
    let mut out = std::io::BufWriter::with_capacity(
        8 << 20,
        std::fs::OpenOptions::new().create(true).append(true).open(&out_path).map_err(|e| format!("{}: {e}", out_path.display()))?,
    );
    if done == 0 && std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0) == 0 {
        out.write_all(MAGIC).map_err(|e| e.to_string())?;
        for v in [1u32, TAPS.len() as u32, h as u32] {
            out.write_all(&v.to_le_bytes()).map_err(|e| e.to_string())?;
        }
        for t in TAPS {
            out.write_all(&(t as u32).to_le_bytes()).map_err(|e| e.to_string())?;
        }
    }
    eprintln!("writing {} ({} conversations already there) · gentle mode: {} threads, below-normal priority, working {:.0}% of the time", out_path.display(), done, threads, duty * 100.0);
    let reader = std::io::BufReader::new(std::fs::File::open(corpus).map_err(|e| format!("{corpus}: {e}"))?);
    let limit: f64 = std::env::var("LMX_DATA_SECS").ok().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    let t0 = Instant::now();
    let (mut convs, mut toks, mut agree, mut masked) = (0usize, 0usize, 0usize, 0usize);
    for (li, line) in reader.lines().enumerate() {
        if convs >= max_convs || (limit > 0.0 && t0.elapsed().as_secs_f64() > limit) {
            break;
        }
        if li < done {
            continue;
        }
        let msgs = line.ok().and_then(|l| messages(&l));
        let Some(msgs) = msgs else {
            out.write_all(&0u32.to_le_bytes()).map_err(|e| e.to_string())?;
            continue;
        };
        let (mut ids, mut mask) = build(&tok, &msgs)?;
        ids.truncate(max_len);
        mask.truncate(max_len);
        if mask.iter().filter(|&&m| m == 1).count() < 16 {
            out.write_all(&0u32.to_le_bytes()).map_err(|e| e.to_string())?;
            continue;
        }
        let n = ids.len();
        let mut sess = g.session()?;
        let mut am = Vec::with_capacity(n);
        let mut taps = Vec::with_capacity(n * TAPS.len() * h);
        let mut tc = Instant::now();
        for ch in ids.chunks(g.prefill_chunk()) {
            let r = g.with_late_retry(&mut sess, ch.len(), |g, s| g.forward_batch(s, ch, true))?.ok_or("no output")?;
            am.extend(r.iter().map(|v| *v as u32));
            taps.extend(g.read_taps(ch.len())?);
            g.maintain_n(ch.len(), 4 * ch.len())?;
            let worked = tc.elapsed().as_secs_f64();
            std::thread::sleep(std::time::Duration::from_secs_f64(worked * (1.0 - duty) / duty));
            tc = Instant::now();
        }
        let rows = n * TAPS.len();
        let mut scales = vec![0f32; rows];
        let mut q = vec![0u8; rows * h];
        for r in 0..rows {
            let row = &taps[r * h..(r + 1) * h];
            let s = row.iter().fold(0f32, |m, v| m.max(v.abs())) / 127.0;
            let inv = if s > 0.0 { 1.0 / s } else { 0.0 };
            scales[r] = s;
            for (i, v) in row.iter().enumerate() {
                q[r * h + i] = (v * inv).round().clamp(-127.0, 127.0) as i8 as u8;
            }
        }
        let w = |out: &mut std::io::BufWriter<std::fs::File>, b: &[u8]| out.write_all(b).map_err(|e| e.to_string());
        w(&mut out, &(n as u32).to_le_bytes())?;
        w(&mut out, &ids.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>())?;
        w(&mut out, &am.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>())?;
        w(&mut out, &mask)?;
        w(&mut out, &scales.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>())?;
        w(&mut out, &q)?;
        for i in 0..n.saturating_sub(1) {
            if mask[i + 1] == 1 {
                masked += 1;
                if am[i] == ids[i + 1] {
                    agree += 1;
                }
            }
        }
        convs += 1;
        toks += n;
        if convs % 10 == 0 {
            out.flush().map_err(|e| e.to_string())?;
            let secs = t0.elapsed().as_secs_f64();
            eprintln!("{} conversations · {} tokens · {:.0} tok/s · Qwen agrees with the reply text on {:.1}% of tokens", done + convs, toks, toks as f64 / secs, 100.0 * agree as f64 / masked.max(1) as f64);
        }
    }
    out.flush().map_err(|e| e.to_string())?;
    eprintln!("done: {} new conversations, {} tokens in {:.0}s", convs, toks, t0.elapsed().as_secs_f64());
    Ok(())
}
