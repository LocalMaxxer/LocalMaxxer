use crate::catalog::{self, ModelSpec, Variant};
use crate::gguf::{split_pattern, Gguf, Model};
use crate::{ipc, json, quant, runtime};
use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const PREFIX: &str = "local:";
const ARCH: &str = "qwen4exp";

#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub id: String,
    pub path: PathBuf,
    pub name: String,
}

pub fn is_local(id: &str) -> bool {
    id.starts_with(PREFIX)
}

pub fn entries() -> Vec<Entry> {
    entries_in(&runtime::models_dir())
}

fn entries_in(models: &Path) -> Vec<Entry> {
    let file = models.join("local-models.json");
    let text = match std::fs::read_to_string(&file) {
        Ok(t) => t,
        Err(e) if e.kind() == ErrorKind::NotFound => return Vec::new(),
        Err(e) => {
            ipc::log("info", format!("local-models.json cannot be read: {e}"));
            return Vec::new();
        }
    };
    let list = json::parse(text.trim_start_matches('\u{feff}'));
    let Some(models) = list.as_ref().ok().and_then(|j| j.get("models")).and_then(|m| m.as_arr()) else {
        ipc::log("info", format!("local-models.json is not valid: {}", list.err().unwrap_or("it has no list of models".into())));
        return Vec::new();
    };
    let mut out: Vec<Entry> = Vec::new();
    for m in models {
        let text = |k: &str| m.str_of(k).filter(|s| !s.is_empty());
        let (Some(id), Some(path), Some(name)) = (text("id"), text("path"), text("name")) else { continue };
        if is_local(id) && !out.iter().any(|e| e.id == id) {
            out.push(Entry { id: id.into(), path: path.into(), name: name.into() });
        }
    }
    out
}

pub fn resolve(id: &str) -> Result<PathBuf, String> {
    resolve_in(entries(), id)
}

fn resolve_in(list: Vec<Entry>, id: &str) -> Result<PathBuf, String> {
    let path = match list.into_iter().find(|e| e.id == id) {
        Some(e) => Some(e.path),
        None => id.strip_prefix(PREFIX).map(PathBuf::from).filter(|p| p.is_absolute()),
    };
    path.map(|p| shards(&p).swap_remove(0)).ok_or("This model is no longer in your list. Add the file again.".into())
}

pub fn find(id: &str) -> Result<PathBuf, String> {
    let path = resolve(id)?;
    check(&path)?;
    Ok(path)
}

fn shards(path: &Path) -> Vec<PathBuf> {
    match path.file_name().and_then(|n| n.to_str()).and_then(split_pattern) {
        Some((prefix, total, suffix)) if total > 0 => (1..=total).map(|i| path.with_file_name(format!("{prefix}{i:05}-of-{total:05}{suffix}"))).collect(),
        _ => vec![path.to_path_buf()],
    }
}

fn name_of(path: &Path) -> String {
    path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned()
}

fn incomplete(path: &Path) -> String {
    format!("The model file {} is incomplete. Download it again.", name_of(path))
}

fn open(path: &Path) -> Result<Gguf, String> {
    let name = name_of(path);
    let g = Gguf::open(path).map_err(|e| {
        if e.starts_with("truncated") {
            incomplete(path)
        } else if e.starts_with("open ") {
            format!("The model file {name} could not be opened. Check that you are allowed to read it and that no other program is blocking it.")
        } else if e.ends_with("is not a GGUF file") {
            format!("The file {name} is not a GGUF model. Choose a file that ends in .gguf.")
        } else {
            format!("The model file {name} cannot be read ({e}). Download it again or choose another file.")
        }
    })?;
    if g.complete { Ok(g) } else { Err(incomplete(path)) }
}

pub fn check(path: &Path) -> Result<Model, String> {
    let paths = shards(path);
    let gone: Vec<&PathBuf> = paths.iter().filter(|p| !p.is_file()).collect();
    let part = |p: &Path| PathBuf::from(format!("{}.part", p.display())).is_file();
    let missing: Vec<&PathBuf> = gone.iter().copied().filter(|p| !part(p)).collect();
    if missing.len() == paths.len() {
        return Err(format!("The model file was not found: {}. It may have been moved or deleted, so add it again.", path.display()));
    }
    if let Some(p) = missing.first() {
        let are = if missing.len() == 1 { "is" } else { "are" };
        return Err(format!("This model is split into {} files and {} {are} missing, for example {}. Put all parts in the same folder.", paths.len(), missing.len(), name_of(p)));
    }
    if let Some(p) = gone.first() {
        return Err(incomplete(p));
    }
    let model = Model { shards: paths.iter().map(|p| open(p)).collect::<Result<_, _>>()?, missing: Vec::new() };
    let arch = model.meta().str("general.architecture").unwrap_or("unknown");
    if arch != ARCH {
        return Err(format!("This file uses the architecture '{arch}'. Only Qwen 4 models (qwen4exp) can be loaded from a file."));
    }
    let count = model.meta().u64("split.count").unwrap_or(1);
    if count > paths.len() as u64 {
        return Err(format!("The file {} is one of {count} parts of a model. Put all parts in the same folder and keep their original names, which end in -00001-of-{count:05}.gguf and so on.", name_of(&paths[0])));
    }
    if let Some((g, t)) = model.tensors().find(|(_, t)| !quant::supported(t.ggml_type)) {
        return Err(format!("The model file {} uses the format {}, which is not supported. Choose a version in another format, for example Q4_K_M.", name_of(&g.path), t.type_name()));
    }
    if let Some(what) = lacks(&model) {
        return Err(format!("The model file {} does not contain everything a Qwen 4 model needs ({what} is missing). Download it again or choose another file.", name_of(&paths[0])));
    }
    Ok(model)
}

pub struct Item {
    pub entry: Entry,
    context: String,
    base: ModelSpec<'static>,
    pub variant: Variant,
    pub problem: Option<String>,
}

impl Item {
    pub fn spec(&self) -> ModelSpec<'_> {
        ModelSpec { id: &self.entry.id, name: &self.entry.name, short: &self.entry.name, context: &self.context, ..self.base }
    }
}

pub fn items() -> Vec<Item> {
    entries().into_iter().map(item).collect()
}

fn item(entry: Entry) -> Item {
    let like = catalog::MODELS.iter().find(|m| m.arch == ARCH).expect("the catalog has a qwen4exp model");
    let mut base = ModelSpec { maker: "Local file", released: "", blurb: "Imported from this PC.", aa_index: None, smarts: 0, has_mtp: false, variants: &[], ..*like };
    let q = like.variants[0];
    let mut variant = Variant { id: "local", label: "Local file", note: "Imported from this PC", dir: "", quality: 3, ..q };
    let problem = match resolve_in(vec![entry.clone()], &entry.id).and_then(|p| check(&p)) {
        Ok(model) => {
            measure(&model, &mut base, &mut variant);
            None
        }
        Err(e) => Some(e),
    };
    Item { context: context_text(base.max_context), entry, base, variant, problem }
}

fn measure(model: &Model, spec: &mut ModelSpec<'static>, variant: &mut Variant) {
    let num = |k: &str| model.meta().u64(&format!("{ARCH}.{k}")).unwrap_or(0);
    let blocks = num("block_count").saturating_sub(num("nextn_predict_layers"));
    let (mut experts, mut body, mut embed, mut side) = ((0u64, 0u64), (0u64, 0u64), 0u64, 0u64);
    for (_, t) in model.tensors() {
        if t.name.strip_prefix("blk.").and_then(|r| r.split('.').next()?.parse::<u64>().ok()).is_some_and(|l| l >= blocks) {
            continue;
        }
        if t.name == "token_embd.weight" {
            embed += t.n_elements;
        } else if t.name == "per_layer_token_embd.weight" {
            side += t.n_bytes;
        } else {
            let sum = if t.name.ends_with("_exps.weight") { &mut experts } else { &mut body };
            sum.0 += t.n_elements;
            sum.1 += t.n_bytes;
        }
    }
    let per_block = num("expert_count").max(1);
    let scale = blocks as f64 / spec.layers as f64;
    let bpw = |(elements, bytes): (u64, u64)| bytes as f64 * 8.0 / elements.max(1) as f64;
    spec.expert_params = experts.0 as f64;
    spec.expert_count = blocks.saturating_mul(per_block).clamp(1, u32::MAX as u64) as u32;
    spec.routed_params_per_token = experts.0 as f64 * num("expert_used_count") as f64 / per_block as f64;
    spec.body_params = body.0 as f64;
    spec.embed_params = embed as f64;
    spec.side_table_gb = side as f64 / 1e9;
    spec.kv_gb_32k *= scale;
    spec.kv_kb_per_token *= scale;
    spec.layers = blocks as u32;
    if let Some(n) = Some(num("context_length")).filter(|n| *n > 0) {
        spec.max_context = n.min(u32::MAX as u64) as u32;
    }
    variant.expert_bpw = bpw(experts);
    variant.body_bpw = bpw(body);
    variant.download_gb = model.shards.iter().map(|s| s.file_len).sum::<u64>() as f64 / 1e9;
}

fn context_text(n: u32) -> String {
    match n {
        1_000_000.. => format!("{}M tokens", (n as f64 / 1048576.0).round()),
        1000.. => format!("{}K tokens", if n % 1000 == 0 { n / 1000 } else { n / 1024 }),
        _ => format!("{n} tokens"),
    }
}

const NUMBERS: &[&str] = &[
    "block_count", "embedding_length", "embedding_length_per_layer_input", "attention.head_count", "rope.dimension_count",
    "expert_count", "expert_used_count", "expert_feed_forward_length", "hyper_connection.count", "hyper_connection.low_rank",
    "ssm.group_count", "ssm.time_step_rank", "ssm.state_size", "ssm.conv_kernel", "ple.heads_per_ngram", "ple.ngram_size", "ple.eos_token_id",
];
const MIXER: &[&str] = &["attn_qkv_gate.weight", "ssm_beta_alpha.weight", "ssm_conv1d.weight", "ssm_a", "ssm_dt.bias", "ssm_norm.weight", "ssm_out.weight"];
const ATTENTION: &[&str] = &["attn_q.weight", "attn_k.weight", "attn_v.weight", "attn_output.weight"];
const INDEXER: &[&str] = &["indexer.q_proj.weight", "indexer.k_proj.weight", "indexer.q_norm.weight", "indexer.k_norm.weight"];
const PLE: &[&str] = &["ple_key.weight", "ple_value.weight", "ple_norm_key.weight", "ple_norm_query.weight", "ple_norm_conv.weight", "ple_conv1d.weight"];

fn lacks(model: &Model) -> Option<String> {
    let meta = model.meta();
    let key = |k: &str| format!("{ARCH}.{k}");
    let num = |k: &str| meta.u64(&key(k)).unwrap_or(0);
    let len = |k: &str| meta.get(k).and_then(|v| v.as_arr()).map(|a| a.len() as u64).unwrap_or(0);
    if let Some(k) = NUMBERS.iter().find(|k| meta.u64(&key(k)).is_none()) {
        return Some(key(k));
    }
    let blocks = num("block_count").saturating_sub(num("nextn_predict_layers"));
    let ple = meta.get(&key("ple.layers")).and_then(|v| v.as_arr()).and_then(|a| a.first()).and_then(|v| v.as_u64());
    let heads = if ple.is_some() { num("ple.heads_per_ngram").saturating_mul(num("ple.ngram_size").saturating_sub(1)) } else { 0 };
    let (kv, rec) = (key("attention.head_count_kv"), key("attention.recurrent_layers"));
    let sizes = meta.get(&key("ple.head_vocab_sizes")).and_then(|v| v.as_arr()).map(|a| a.iter().take_while(|v| v.as_u64().unwrap_or(0) > 0).count() as u64).unwrap_or(0);
    for (k, ok) in [
        (key("block_count"), blocks > 0),
        (key("ple.ngram_size"), num("ple.ngram_size") > 0),
        (key("ssm.conv_kernel"), num("ssm.conv_kernel") > 0),
        (kv.clone(), meta.u64(&kv).is_some() || len(&kv) >= blocks),
        (rec.clone(), len(&rec) >= blocks),
        (key("ple.head_offsets"), len(&key("ple.head_offsets")) >= heads),
        (key("ple.head_vocab_sizes"), sizes >= heads),
        ("tokenizer.ggml.tokens".into(), len("tokenizer.ggml.tokens") > 0),
        ("tokenizer.ggml.eos_token_id".into(), meta.u64("tokenizer.ggml.eos_token_id").is_some()),
    ] {
        if !ok {
            return Some(k);
        }
    }

    let names: HashSet<&str> = model.tensors().map(|(_, t)| t.name.as_str()).collect();
    let has = |n: &str| names.contains(n);
    let plain = num("hyper_connection.count") <= 1 && !has("output_hc_norm.weight");
    let mut need: Vec<String> = vec!["token_embd.weight".into()];
    if ple.is_some() {
        need.push("per_layer_token_embd.weight".into());
    }
    if !plain {
        need.extend(["norm", "down", "up"].map(|p| format!("output_hc_{p}.weight")));
    } else if !has("token_embd_norm.weight") {
        need.push("output_norm.weight".into());
    }
    let recurrent: Vec<bool> = meta.get(&rec)?.as_arr()?.iter().map(|v| v.as_u64() == Some(1)).collect();
    let first = recurrent.iter().take(blocks as usize).position(|r| !r).unwrap_or(0);
    let indexed = INDEXER[..2].iter().all(|n| has(&format!("blk.{first}.{n}")));
    for l in 0..blocks {
        if let Some(n) = need.iter().find(|n| !has(n)) {
            return Some(n.clone());
        }
        need.clear();
        let mut add = |n: &str| need.push(format!("blk.{l}.{n}"));
        let have = |n: &str| has(&format!("blk.{l}.{n}"));
        if ple == Some(l) {
            PLE.iter().for_each(|n| add(n));
        }
        if plain {
            add("attn_norm.weight");
            if !have("post_attention_norm.weight") {
                add("ffn_norm.weight");
            }
        } else {
            for p in ["hc_attn", "hc_ffn"] {
                add(&format!("{p}_norm.weight"));
                add(&format!("{p}_up.weight"));
                add(&format!("{p}_down_inject.weight"));
            }
        }
        if recurrent[l as usize] {
            MIXER.iter().for_each(|n| add(n));
        } else {
            ATTENTION.iter().for_each(|n| add(n));
            if indexed {
                INDEXER.iter().for_each(|n| add(n));
            }
        }
        if l < num("leading_dense_block_count") || !have("ffn_gate_inp.weight") && have("ffn_gate.weight") {
            ["ffn_gate.weight", "ffn_up.weight", "ffn_down.weight"].iter().for_each(|n| add(n));
            continue;
        }
        add("ffn_gate_inp.weight");
        add("ffn_down_exps.weight");
        if !have("ffn_gate_up_exps.weight") {
            add("ffn_gate_exps.weight");
            add("ffn_up_exps.weight");
        }
        if have("ffn_gate_shexp.weight") {
            add("ffn_up_shexp.weight");
            add("ffn_down_shexp.weight");
        }
    }
    need.into_iter().find(|n| !has(n))
}

fn hash(h: u64, bytes: &[u8]) -> u64 {
    bytes.iter().fold(h, |h, &b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

const SEED: u64 = 0xcbf2_9ce4_8422_2325;

pub fn state_dir(models: &Path, id: &str, path: &Path) -> PathBuf {
    let key = id.strip_prefix(PREFIX).unwrap_or(id);
    let key = if !key.is_empty() && key.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase()) { key.to_string() } else { format!("{:016x}", hash(SEED, key.as_bytes())) };
    let print = shards(path).iter().fold(SEED, |h, p| {
        let meta = std::fs::metadata(p).ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let time = meta.and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_nanos() as u64).unwrap_or(0);
        let h = hash(hash(h, name_of(p).as_bytes()), &[0]);
        hash(hash(h, &size.to_le_bytes()), &time.to_le_bytes())
    });
    models.join("local-state").join(key).join(format!("{print:016x}"))
}

pub fn usage_path(id: &str, path: &Path) -> PathBuf {
    let dir = state_dir(&runtime::models_dir(), id, path);
    if let Err(e) = std::fs::create_dir_all(&dir) {
        ipc::log("info", format!("the folder for saved model state could not be created: {e}"));
    }
    dir.join("expert-usage.bin")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    struct Tmp(PathBuf);
    impl Tmp {
        fn new() -> Tmp {
            static N: AtomicU32 = AtomicU32::new(0);
            let t = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let d = std::env::temp_dir().join(format!("lmx local tést äöü {}-{}-{t}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
            std::fs::create_dir_all(&d).unwrap();
            Tmp(d)
        }
        fn put(&self, name: &str, data: &[u8]) -> PathBuf {
            let p = self.0.join(name);
            std::fs::write(&p, data).unwrap();
            p
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    enum V {
        U(u32),
        S(&'static str),
        A(Vec<u32>),
        T(Vec<String>),
    }
    type T = (String, Vec<u64>, u32);

    fn text(b: &mut Vec<u8>, s: &str) {
        b.extend((s.len() as u64).to_le_bytes());
        b.extend(s.as_bytes());
    }

    fn gguf(kv: &[(String, V)], tensors: &[T]) -> Vec<u8> {
        let mut b = b"GGUF".to_vec();
        b.extend(3u32.to_le_bytes());
        b.extend((tensors.len() as u64).to_le_bytes());
        b.extend((kv.len() as u64).to_le_bytes());
        let arr = |b: &mut Vec<u8>, ty: u32, n: usize| {
            b.extend(9u32.to_le_bytes());
            b.extend(ty.to_le_bytes());
            b.extend((n as u64).to_le_bytes());
        };
        for (k, v) in kv {
            text(&mut b, k);
            match v {
                V::U(x) => b.extend([4u32.to_le_bytes(), x.to_le_bytes()].concat()),
                V::S(s) => {
                    b.extend(8u32.to_le_bytes());
                    text(&mut b, s);
                }
                V::A(a) => {
                    arr(&mut b, 4, a.len());
                    a.iter().for_each(|x| b.extend(x.to_le_bytes()));
                }
                V::T(a) => {
                    arr(&mut b, 8, a.len());
                    a.iter().for_each(|s| text(&mut b, s));
                }
            }
        }
        let (mut at, mut spans) = (0u64, Vec::new());
        for (name, dims, ty) in tensors {
            text(&mut b, name);
            b.extend((dims.len() as u32).to_le_bytes());
            dims.iter().for_each(|d| b.extend(d.to_le_bytes()));
            b.extend(ty.to_le_bytes());
            b.extend(at.to_le_bytes());
            let n = dims.iter().product::<u64>();
            spans.push((at, n));
            at = (at + n * 4).next_multiple_of(32);
        }
        b.resize(b.len().next_multiple_of(32), 0);
        let base = b.len();
        for (at, n) in spans {
            b.resize(base + at as usize, 0);
            (0..n).for_each(|i| b.extend((0.1 + (i % 7) as f32 * 0.05).to_le_bytes()));
        }
        b
    }

    fn meta(arch: &'static str) -> Vec<(String, V)> {
        let mut kv: Vec<(String, V)> = vec![("general.architecture".into(), V::S(arch))];
        for (k, v) in [
            ("block_count", 2), ("embedding_length", 4), ("embedding_length_per_layer_input", 2), ("attention.head_count", 1), ("attention.head_count_kv", 1),
            ("rope.dimension_count", 4), ("expert_count", 2), ("expert_used_count", 1), ("expert_feed_forward_length", 4), ("hyper_connection.count", 2),
            ("hyper_connection.low_rank", 2), ("ssm.group_count", 1), ("ssm.time_step_rank", 1), ("ssm.state_size", 4), ("ssm.conv_kernel", 2),
            ("ple.heads_per_ngram", 2), ("ple.ngram_size", 2), ("ple.eos_token_id", 0),
        ] {
            kv.push((format!("{ARCH}.{k}"), V::U(v)));
        }
        for (k, v) in [("attention.recurrent_layers", vec![1, 0]), ("ple.layers", vec![0]), ("ple.layer_multipliers", vec![3, 5, 7]), ("ple.head_offsets", vec![0, 4]), ("ple.head_vocab_sizes", vec![4, 4])] {
            kv.push((format!("{ARCH}.{k}"), V::A(v)));
        }
        kv.push(("tokenizer.ggml.tokens".into(), V::T((0..8).map(|i| format!("t{i}")).collect())));
        kv.push(("tokenizer.ggml.eos_token_id".into(), V::U(0)));
        kv
    }

    fn tensors(fused: bool) -> Vec<T> {
        let mut t: Vec<(String, Vec<u64>)> = Vec::new();
        for (n, d) in [("token_embd.weight", vec![4, 8]), ("per_layer_token_embd.weight", vec![2, 8]), ("output_hc_norm.weight", vec![8]), ("output_hc_down.weight", vec![8, 2]), ("output_hc_up.weight", vec![2, 8])] {
            t.push((n.into(), d));
        }
        for l in 0..2 {
            let mut add = |n: &str, d: &[u64]| t.push((format!("blk.{l}.{n}"), d.to_vec()));
            for p in ["hc_attn", "hc_ffn"] {
                add(&format!("{p}_norm.weight"), &[8]);
                add(&format!("{p}_down_inject.weight"), &[8, 4]);
                add(&format!("{p}_up.weight"), &[2, 8]);
            }
            if l == 0 {
                let ple: [&[u64]; 6] = [&[4, 8], &[4, 4], &[8], &[8], &[8], &[2, 8]];
                PLE.iter().zip(ple).for_each(|(n, d)| add(n, d));
                let mixer: [&[u64]; 7] = [&[4, 16], &[4, 2], &[2, 12], &[1], &[1], &[4], &[4, 4]];
                MIXER.iter().zip(mixer).for_each(|(n, d)| add(n, d));
            } else {
                ATTENTION.iter().for_each(|n| add(n, &[4, 4]));
            }
            add("ffn_gate_inp.weight", &[4, 2]);
            add("ffn_down_exps.weight", &[4, 4, 2]);
            if fused {
                add("ffn_gate_up_exps.weight", &[4, 8, 2]);
            } else {
                add("ffn_gate_exps.weight", &[4, 4, 2]);
                add("ffn_up_exps.weight", &[4, 4, 2]);
            }
        }
        t.into_iter().map(|(n, d)| (n, d, 0)).collect()
    }

    fn good() -> Vec<u8> {
        gguf(&meta(ARCH), &tensors(true))
    }

    fn fails(p: &Path) -> String {
        check(p).err().expect("the check should fail")
    }

    #[test]
    fn registry() {
        let d = Tmp::new();
        assert!(entries_in(&d.0).is_empty());
        for bad in ["", "{", "[]", "{\"version\":1}", "{\"models\":5}"] {
            d.put("local-models.json", bad.as_bytes());
            assert!(entries_in(&d.0).is_empty(), "{bad}");
        }
        d.put("local-models.json", &[0xff, 0xfe, 0x00]);
        assert!(entries_in(&d.0).is_empty());
        let text = "\u{feff}{\"version\":1,\"models\":[{\"id\":\"local:a1\",\"path\":\"/m/Grün 1.gguf\",\"name\":\"One\",\"size\":5},\
            {\"id\":\"local:a1\",\"path\":\"/m/2.gguf\",\"name\":\"Twice\"},{\"id\":\"a2\",\"path\":\"/m/3.gguf\",\"name\":\"No prefix\"},\
            {\"id\":\"local:a3\",\"name\":\"No path\"},{\"id\":\"local:a4\",\"path\":\"/m/4.gguf\"},{\"path\":\"/m/5.gguf\",\"name\":\"No id\"},7,\
            {\"id\":\"local:a6\",\"path\":\"/m/6.gguf\",\"name\":\"Six\"}]}";
        d.put("local-models.json", text.as_bytes());
        let e = entries_in(&d.0);
        assert_eq!(e.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["local:a1", "local:a6"]);
        assert_eq!((e[0].path.as_path(), e[0].name.as_str()), (Path::new("/m/Grün 1.gguf"), "One"));
    }

    #[test]
    fn order_of_resolving() {
        let d = Tmp::new();
        let (a, b) = (d.0.join("a.gguf"), d.0.join("b.gguf"));
        let direct = format!("local:{}", a.display());
        let entry = |id: &str, path: &Path| Entry { id: id.into(), path: path.into(), name: "x".into() };
        assert_eq!(resolve_in(vec![entry("local:1f", &b)], "local:1f"), Ok(b.clone()));
        assert_eq!(resolve_in(vec![entry("local:1f", &b)], &direct), Ok(a));
        assert_eq!(resolve_in(vec![entry(&direct, &b)], &direct), Ok(b));
        for id in ["local:2f", "local:", "local:models/a.gguf", "local:../a.gguf", "qwen4-35b-a3b"] {
            assert_eq!(resolve_in(Vec::new(), id), Err("This model is no longer in your list. Add the file again.".into()), "{id}");
        }
        let (one, two) = (d.0.join("m-00001-of-00002.gguf"), d.0.join("m-00002-of-00002.gguf"));
        assert_eq!(resolve_in(vec![entry("local:1f", &two)], "local:1f"), Ok(one));
    }

    #[test]
    fn good_file_passes_and_runs() {
        let d = Tmp::new();
        for fused in [true, false] {
            let p = d.put("Größe Übung 1.gguf", &gguf(&meta(ARCH), &tensors(fused)));
            assert_eq!(check(&p).unwrap().shards.len(), 1);
            let m = crate::model::Model::load(&p, 1).unwrap();
            let mut s = m.session();
            for tok in 1..4 {
                let logits = m.forward(&mut s, tok, true).unwrap();
                assert!(logits.len() == 8 && logits.iter().all(|v| v.is_finite()));
            }
        }
    }

    #[test]
    fn each_tensor_and_key_is_needed() {
        let d = Tmp::new();
        for fused in [true, false] {
            for i in 0..tensors(fused).len() {
                let mut t = tensors(fused);
                let name = t.remove(i).0;
                let e = fails(&d.put("m.gguf", &gguf(&meta(ARCH), &t)));
                assert!(e.contains("is missing") && (e.contains(&name) || name.contains("gate_up_exps")), "{name}: {e}");
            }
        }
        for i in 1..meta(ARCH).len() {
            let mut kv = meta(ARCH);
            let key = kv.remove(i).0;
            let r = check(&d.put("m.gguf", &gguf(&kv, &tensors(true))));
            if key.ends_with("ple.layers") || key.ends_with("layer_multipliers") {
                assert!(r.is_ok());
            } else {
                assert!(r.err().unwrap().contains(&key), "{key}");
            }
        }
    }

    #[test]
    fn bad_files() {
        let d = Tmp::new();
        let p = d.0.join("fort.gguf");
        assert_eq!(fails(&p), format!("The model file was not found: {}. It may have been moved or deleted, so add it again.", p.display()));
        assert!(fails(&d.0).contains("was not found"));
        let p = d.put("notes.gguf", b"this is only a text file");
        assert_eq!(fails(&p), "The file notes.gguf is not a GGUF model. Choose a file that ends in .gguf.");
        let all = good();
        for n in [0, 10, 200, all.len() - 40] {
            let p = d.put("cut.gguf", &all[..n]);
            assert_eq!(fails(&p), "The model file cut.gguf is incomplete. Download it again.", "{n}");
        }
        d.put("run.gguf.part", &all);
        assert_eq!(fails(&d.0.join("run.gguf")), "The model file run.gguf is incomplete. Download it again.");
        let p = d.put("llama.gguf", &gguf(&meta("llama"), &tensors(true)));
        assert_eq!(fails(&p), "This file uses the architecture 'llama'. Only Qwen 4 models (qwen4exp) can be loaded from a file.");
        let mut t = tensors(true);
        t[0].2 = 26;
        let p = d.put("type.gguf", &gguf(&meta(ARCH), &t));
        assert_eq!(fails(&p), "The model file type.gguf uses the format I32, which is not supported. Choose a version in another format, for example Q4_K_M.");
        let mut t = tensors(true);
        t[0].1 = vec![0, 8];
        assert!(fails(&d.put("zero.gguf", &gguf(&meta(ARCH), &t))).contains("a dimension is zero"));
    }

    #[test]
    fn split_files() {
        let d = Tmp::new();
        let t = tensors(true);
        let name = |i: u32| format!("mein modell-{i:05}-of-00003.gguf");
        d.put(&name(1), &gguf(&meta(ARCH), &t[..10]));
        let second = d.put(&name(2), &gguf(&[], &t[10..20]));
        assert_eq!(fails(&second), "This model is split into 3 files and 1 is missing, for example mein modell-00003-of-00003.gguf. Put all parts in the same folder.");
        d.put(&name(3), &gguf(&[], &t[20..]));
        let m = check(&second).unwrap();
        assert_eq!(m.shards.iter().map(|s| name_of(&s.path)).collect::<Vec<_>>(), [name(1), name(2), name(3)]);
        std::fs::remove_file(d.0.join(name(1))).unwrap();
        std::fs::remove_file(d.0.join(name(3))).unwrap();
        assert_eq!(fails(&second), "This model is split into 3 files and 2 are missing, for example mein modell-00001-of-00003.gguf. Put all parts in the same folder.");
        let mut kv = meta(ARCH);
        kv.push(("split.count".into(), V::U(3)));
        let e = fails(&d.put("renamed.gguf", &gguf(&kv, &t[..10])));
        assert_eq!(e, "The file renamed.gguf is one of 3 parts of a model. Put all parts in the same folder and keep their original names, which end in -00001-of-00003.gguf and so on.");
    }

    fn entry(id: &str, path: &Path) -> Entry {
        Entry { id: id.into(), path: path.into(), name: "My model".into() }
    }

    fn budget() -> crate::tuner::Budget {
        crate::tuner::Budget { cpu_only: false, usable_vram_gib: 7.0, ram_total_gib: 32.0, ram_budget_gib: 24.0, gpu_bw_gbs: 250.0, ram_bw_gbs: 60.0, pcie_gbs: 12.0, measured: true }
    }

    #[test]
    fn numbers_of_a_local_model() {
        let d = Tmp::new();
        let mut kv = meta(ARCH);
        kv.push((format!("{ARCH}.context_length"), V::U(131072)));
        let bytes = gguf(&kv, &tensors(true));
        let i = item(entry("local:1f", &d.put("m.gguf", &bytes)));
        assert_eq!(i.problem, None);
        let m = i.spec();
        assert_eq!((m.id, m.name, m.short, m.context, m.max_context), ("local:1f", "My model", "My model", "128K tokens", 131072));
        assert_eq!((m.expert_params, m.expert_count, m.routed_params_per_token), (192.0, 4, 96.0));
        assert_eq!((m.body_params, m.embed_params, m.side_table_gb), (550.0, 32.0, 64.0 / 1e9));
        assert_eq!((m.layers, m.kv_gb_32k, m.kv_kb_per_token), (2, 0.45 * (2.0 / 40.0), 11.5 * (2.0 / 40.0)));
        assert_eq!((i.variant.id, i.variant.expert_bpw, i.variant.body_bpw, i.variant.download_gb), ("local", 32.0, 32.0, bytes.len() as f64 / 1e9));
        assert!(m.variants.is_empty());

        let mut kv = meta(ARCH);
        kv.push((format!("{ARCH}.nextn_predict_layers"), V::U(1)));
        let i = item(entry("local:2f", &d.put("n.gguf", &gguf(&kv, &tensors(true)))));
        let m = i.spec();
        assert_eq!((m.layers, m.expert_params, m.expert_count, m.routed_params_per_token, m.body_params), (1, 96.0, 2, 48.0, 366.0));
        assert_eq!((m.context, m.max_context), ("1M tokens", 1 << 20));
        assert_eq!([context_text(128000), context_text(4096), context_text(512)], ["128K tokens", "4K tokens", "512 tokens"]);
    }

    #[test]
    fn local_models_in_the_list() {
        let d = Tmp::new();
        let items = [item(entry("local:bad", &d.0.join("gone.gguf"))), item(entry("local:good", &d.put("m.gguf", &good())))];
        assert!(items[0].problem.as_ref().unwrap().contains("was not found"));
        let m = items[0].spec();
        for v in [m.expert_params, m.routed_params_per_token, m.body_params, m.embed_params, m.side_table_gb, m.kv_gb_32k, m.kv_kb_per_token, items[0].variant.expert_bpw, items[0].variant.body_bpw] {
            assert!(v.is_finite() && v > 0.0);
        }
        let b = budget();
        let text = |l: &[crate::json::Json]| l.iter().map(|j| j.to_string()).collect::<Vec<_>>();
        let (plain, list) = (crate::tuner::model_list(&b, &[]), crate::tuner::model_list(&b, &items));
        assert_eq!(list.len(), plain.len() + 2);
        assert_eq!(text(&list[..plain.len()]), text(&plain));
        assert!(plain.iter().all(|j| j.get("local").is_none() && j.get("problem").is_none()));
        let (bad, ok) = (&list[plain.len()], &list[plain.len() + 1]);
        assert_eq!((bad.str_of("id"), ok.str_of("id")), (Some("local:bad"), Some("local:good")));
        assert_eq!((bad.bool_of("local"), bad.bool_of("runs"), bad.bool_of("fits"), bad.str_of("problem")), (Some(true), Some(false), Some(false), items[0].problem.as_deref()));
        assert!(bad.get("plan").is_none());
        assert_eq!((ok.bool_of("local"), ok.bool_of("runs"), ok.bool_of("fits"), ok.bool_of("turbo"), ok.get("problem").is_none()), (Some(true), Some(true), Some(true), Some(false), true));
        assert!(ok.get("plan").unwrap().num_of("tok_s_high").unwrap().is_finite());
        for j in [bad, ok] {
            assert_eq!((j.bool_of("best"), j.bool_of("fastest")), (Some(false), Some(false)));
            assert!(!j.to_string().contains("NaN"));
            println!("{}", j.to_string());
        }
    }

    #[test]
    fn state_folders() {
        let d = Tmp::new();
        let (a, b) = (d.put("a.gguf", &good()), d.put("b.gguf", &good()));
        let first = state_dir(&d.0, "local:1f", &a);
        assert_eq!(first, state_dir(&d.0, "local:1f", &a));
        assert_eq!(first.parent().unwrap(), d.0.join("local-state").join("1f"));
        assert_ne!(first, state_dir(&d.0, "local:2f", &b));
        assert_ne!(first.file_name(), state_dir(&d.0, "local:1f", &b).file_name());
        let direct = state_dir(&d.0, &format!("local:{}", a.display()), &a);
        let key = direct.parent().unwrap();
        assert_eq!(key.parent().unwrap(), d.0.join("local-state"));
        assert!(name_of(key).len() == 16 && name_of(key).bytes().all(|b| b.is_ascii_hexdigit()));
        let f = std::fs::File::options().write(true).open(&a).unwrap();
        f.set_modified(UNIX_EPOCH + std::time::Duration::from_secs(1_000_000)).unwrap();
        drop(f);
        let touched = state_dir(&d.0, "local:1f", &a);
        assert_ne!(first, touched);
        d.put("a.gguf", &[good(), vec![0]].concat());
        assert_ne!(touched, state_dir(&d.0, "local:1f", &a));
        let (one, two) = (d.put("m-00001-of-00002.gguf", b"1"), d.put("m-00002-of-00002.gguf", b"2"));
        let split = state_dir(&d.0, "local:3f", &one);
        assert_eq!(split, state_dir(&d.0, "local:3f", &two));
        d.put("m-00002-of-00002.gguf", b"22");
        assert_ne!(split, state_dir(&d.0, "local:3f", &one));
        assert_eq!(hash(SEED, b"a"), 0xaf63_dc4c_8601_ec8c);
    }
}
