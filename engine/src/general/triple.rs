use super::cpu::{self, act, Cpu, Raw};
use super::flow::*;
use super::spec::{Ffn, Norm, Spec, SILU};
use super::vk::{Card, B};
use crate::gpu::Push;
use crate::kernels;
use crate::pool;

pub trait Streams: Ops {
    fn read(&mut self, sp: &Spec, w: &str, y: usize, n: usize);
    fn write(&mut self, sp: &Spec, mix: &str, w: &str, v: usize, n: usize);
    fn routed(&mut self, sp: &Spec, l: usize, n: usize) -> Result<(), String>;
    fn settle(&mut self, sp: &Spec, l: usize, n: usize) -> Result<(), String>;
    fn tapped(&mut self, sp: &Spec, l: usize, n: usize);
}

pub fn layer<O: Streams>(o: &mut O, sp: &Spec, l: usize, wide: &dyn Fn(&str) -> usize, pos: usize, n: usize) -> Result<(), String> {
    let y = &sp.layers[l];
    let h = sp.hidden;
    let b = |s: &str| format!("blk.{l}.{s}.weight");
    let rms = |w: String| Norm { w, b: None, center: false };
    if y.ffn == Ffn::Moe {
        o.read(sp, &b("hc_moe_read"), Z, n);
        o.norm(&rms(b("ffn_pre_exp_norm")), Z, Z, h, sp.eps, n);
        o.routed(sp, l, n)?;
    }
    o.read(sp, &b("hc_attn_read"), M, n);
    o.norm(&rms(b("attn_norm")), M, M, h, sp.eps, n);
    o.tapped(sp, l, n);
    super::flow::mixer(o, sp, l, pos, n);
    o.write(sp, &b("hc_attn_mix"), &b("hc_attn_write"), Y, n);
    if y.ffn == Ffn::None {
        return Ok(());
    }
    o.read(sp, &b("hc_ffn_read"), M, n);
    o.norm(&rms(b("ffn_norm")), M, M, h, sp.eps, n);
    if y.ffn == Ffn::Moe {
        dense(o, sp, l, "_shexp", M, Y, n, wide("ffn_down_shexp"));
        o.settle(sp, l, n)?;
        o.ew(Ew { a: E, y: Y, len: h, add: true, ..Default::default() }, n);
    } else {
        dense(o, sp, l, "", M, Y, n, wide("ffn_down"));
    }
    o.write(sp, &b("hc_ffn_mix"), &b("hc_ffn_write"), Y, n);
    Ok(())
}

impl Streams for Cpu {
    fn tapped(&mut self, sp: &Spec, l: usize, n: usize) {
        if self.ears.contains(&l) {
            self.heard.push((l, self.s[M][..n * sp.hidden].to_vec()));
        }
    }

    fn read(&mut self, sp: &Spec, w: &str, y: usize, n: usize) {
        let (h, k, c) = (sp.hidden, sp.streams, self.need(w));
        let (x, y) = (Raw(self.s[X].as_mut_ptr()), Raw(self.s[y].as_mut_ptr()));
        pool::get().run(n, |t| {
            let o = y.part(t * h, h);
            o.fill(0.0);
            for i in 0..k {
                kernels::axpy(c[i], x.part((t * k + i) * h, h), o);
            }
        });
    }

    fn write(&mut self, sp: &Spec, mix: &str, w: &str, v: usize, n: usize) {
        let (h, k, m, w) = (sp.hidden, sp.streams, self.need(mix), self.need(w));
        let (x, v) = (Raw(self.s[X].as_mut_ptr()), Raw(self.s[v].as_mut_ptr()));
        pool::get().run(n, |t| {
            let old = x.part(t * k * h, k * h).to_vec();
            for i in 0..k {
                let o = x.part((t * k + i) * h, h);
                o.fill(0.0);
                for j in 0..k {
                    if m[i * k + j] != 0.0 {
                        kernels::axpy(m[i * k + j], &old[j * h..(j + 1) * h], o);
                    }
                }
                kernels::axpy(w[i], v.part(t * h, h), o);
            }
        });
    }

    fn routed(&mut self, sp: &Spec, l: usize, n: usize) -> Result<(), String> {
        let gate = format!("blk.{l}.ffn_gate_inp.weight");
        self.mm(&gate, Z, R, n, true);
        self.mm(&format!("blk.{l}.ffn_latent_down.weight"), Z, Q, n, true);
        let bias = self.need(&format!("blk.{l}.exp_probs_b.bias"));
        let rows = self.files.t[&gate].rows;
        let picks: Vec<_> = (0..n).map(|t| cpu::route(sp, &self.s[R][t * rows..(t + 1) * rows], &bias)).collect();
        let lat = self.files.t[&format!("blk.{l}.ffn_latent_down.weight")].rows;
        let out = cpu::experts(&self.files, sp, l, &self.s[Q], lat, n, &cpu::group(&picks), self.from_disk, None);
        self.s[Q][..n * lat].copy_from_slice(&out);
        self.norm(&Norm { w: format!("blk.{l}.ffn_routed_norm.weight"), b: None, center: false }, Q, Q, lat, sp.eps, n);
        self.mm(&format!("blk.{l}.ffn_latent_up.weight"), Q, E, n, true);
        Ok(())
    }

    fn settle(&mut self, _: &Spec, _: usize, _: usize) -> Result<(), String> {
        Ok(())
    }
}

pub fn on_cpu(o: &mut Cpu, sp: &Spec, l: usize, n: usize) {
    let c = &sp.delta;
    let (d, vd, kh, js) = (c.d, c.vd, c.kh, c.steps);
    let (qn, kn, vn) = (kh * d, kh * js * d, kh * js * vd);
    let ch = qn + kn + vn;
    let b = |s: &str| format!("blk.{l}.{s}");
    o.mm(&b("attn_q.weight"), M, Q, n, true);
    o.mm(&b("attn_k.weight"), M, K, n, true);
    o.mm(&b("attn_v.weight"), M, VAL, n, true);
    o.mm(&b("attn_gate.weight"), M, GATE, n, true);
    o.mm(&b("ssm_alpha.weight"), M, R, n, true);
    o.mm(&b("ssm_beta.weight"), M, BA, n, true);
    if o.s[U].len() < ch * n {
        o.s[U].resize(ch * n, 0.0);
    }
    for t in 0..n {
        let (q, k, v) = (o.s[Q][t * qn..(t + 1) * qn].to_vec(), o.s[K][t * kn..(t + 1) * kn].to_vec(), o.s[VAL][t * vn..(t + 1) * vn].to_vec());
        let to = &mut o.s[U][t * ch..(t + 1) * ch];
        to[..qn].copy_from_slice(&q);
        to[qn..qn + kn].copy_from_slice(&k);
        to[qn + kn..].copy_from_slice(&v);
    }
    o.before(l, ch, n, kh, js);
    o.wash(l, ch, n, U);
    o.after(l, ch, n);
    let an = o.need(&b("ssm_a.weight"));
    let dt = o.need(&b("ssm_dt.bias"));
    let nw = o.need(&b("ssm_norm.weight"));
    let mut st = std::mem::take(&mut o.state[l]);
    st.resize(kh * d * vd, 0.0);
    let mut out = std::mem::take(&mut o.s[O]);
    go_on(c, &mut st, &o.s[MIX][..n * ch], &o.s[R][..n * kh], &o.s[BA][..n * kh * js], &an, &dt, n, Some((&mut out, &o.s[GATE], &nw, sp.eps)));
    o.s[O] = out;
    o.state[l] = st;
    o.mm(&b("attn_output.weight"), O, Y, n, true);
}

type Say<'a> = (&'a mut [f32], &'a [f32], &'a [f32], f32);

#[allow(clippy::too_many_arguments)]
pub fn go_on(c: &super::spec::Delta, st: &mut [f32], mix: &[f32], al: &[f32], be: &[f32], an: &[f32], dt: &[f32], n: usize, say: Option<Say>) {
    let (d, vd, kh, js) = (c.d, c.vd, c.kh, c.steps);
    let (qn, kn) = (kh * d, kh * js * d);
    let ch = qn + kn + kh * js * vd;
    let state = Raw(st.as_mut_ptr());
    let sure = an.iter().all(|v| *v < 0.0);
    let say = say.map(|(o, z, nw, eps)| (Raw(o.as_mut_ptr()), z, nw, eps));
    pool::get().run(kh, |h| {
        let sm = state.part(h * d * vd, d * vd);
        for t in 0..n {
            let m = &mix[t * ch..(t + 1) * ch];
            let unit = |x: &[f32], s: f32| -> Vec<f32> {
                let r = s / (kernels::dot_ff(x, x) + 1e-6).sqrt();
                x.iter().map(|v| v * r).collect()
            };
            let q = unit(&m[h * d..(h + 1) * d], 1.0 / (d as f32).sqrt());
            let x = al[t * kh + h] + dt[h];
            let soft = if x > 20.0 { x } else { (1.0 + x.exp()).ln() };
            let decay = (if sure { an[h] } else { -an[h].exp() } * soft).exp();
            sm.iter_mut().for_each(|v| *v *= decay);
            for j in 0..js {
                let at = qn + (j * kh + h) * d;
                let k = unit(&m[at..at + d], 1.0);
                let vat = qn + kn + (j * kh + h) * vd;
                let v = &m[vat..vat + vd];
                let beta = 1.0 / (1.0 + (-be[t * kh * js + j * kh + h]).exp());
                let mut r = vec![0f32; vd];
                for i in 0..d {
                    kernels::axpy(k[i], &sm[i * vd..(i + 1) * vd], &mut r);
                }
                r.iter_mut().zip(v).for_each(|(a, b)| *a = beta * (b - *a));
                for i in 0..d {
                    kernels::axpy(k[i], &r, &mut sm[i * vd..(i + 1) * vd]);
                }
            }
            let Some((out, z, nw, eps)) = &say else { continue };
            let o = out.part((t * kh + h) * vd, vd);
            o.fill(0.0);
            for i in 0..d {
                kernels::axpy(q[i], &sm[i * vd..(i + 1) * vd], o);
            }
            let z = &z[(t * kh + h) * vd..(t * kh + h + 1) * vd];
            o.iter_mut().zip(z.iter()).for_each(|(o, z)| *o *= act(1, 0.0, *z));
            let r = 1.0 / (kernels::dot_ff(o, o) / vd as f32 + eps).sqrt();
            for (i, v) in o.iter_mut().enumerate() {
                *v *= r * nw[h * vd + i];
            }
        }
    });
}

impl Streams for Card {
    fn tapped(&mut self, _: &Spec, l: usize, n: usize) {
        if let Some(i) = self.ears.as_ref().and_then(|e| e.layers.iter().position(|x| *x == l)) {
            self.listen(i, n);
        }
    }

    fn read(&mut self, sp: &Spec, w: &str, y: usize, n: usize) {
        let (x, y, w) = (self.s[X].a, self.s[y].a, self.vector(w));
        streams(self, sp, x, w, w, y, y, 0, n);
    }

    fn write(&mut self, sp: &Spec, mix: &str, w: &str, v: usize, n: usize) {
        let (x, v, m, w) = (self.s[X].a, self.s[v].a, self.vector(mix), self.vector(w));
        streams(self, sp, x, w, m, v, x, 1, n);
    }

    fn routed(&mut self, sp: &Spec, l: usize, n: usize) -> Result<(), String> {
        let gate = format!("blk.{l}.ffn_gate_inp.weight");
        let down = format!("blk.{l}.ffn_latent_down.weight");
        self.mm(&gate, Z, R, n, false);
        self.mm(&down, Z, Q, n, true);
        let (rows, lat) = (self.w[&gate].rows, self.w[&down].rows);
        let list = [(self.s[Q], n * lat), (self.s[R], n * rows)];
        let mut got = self.hear(&list)?;
        let logits = got.pop().unwrap();
        let x = got.pop().unwrap();
        let bias = self.files.get(&format!("blk.{l}.exp_probs_b.bias")).map(|w| w.to_vec()).unwrap_or_default();
        let picks: Vec<_> = (0..n).map(|t| cpu::route(sp, &logits[t * rows..(t + 1) * rows], &bias)).collect();
        self.pending = Some(super::hot::start(self, sp, l, x, lat, lat, Q, n, cpu::group(&picks), E)?);
        Ok(())
    }

    fn settle(&mut self, sp: &Spec, l: usize, n: usize) -> Result<(), String> {
        let Some(rest) = self.pending.take() else { return Ok(()) };
        let lat = self.w[&format!("blk.{l}.ffn_latent_down.weight")].rows;
        super::hot::settle(self, sp, l, rest, lat, lat, n, K, E)?;
        self.norm(&Norm { w: format!("blk.{l}.ffn_routed_norm.weight"), b: None, center: false }, E, K, lat, sp.eps, n);
        self.mm(&format!("blk.{l}.ffn_latent_up.weight"), K, E, n, true);
        Ok(())
    }
}

fn streams(o: &mut Card, sp: &Spec, x: u64, w: u64, m: u64, v: u64, y: u64, write: u32, n: usize) {
    let p = Push::new().addr(x).addr(w).addr(m).addr(v).addr(y).u32(sp.hidden as u32).u32(sp.streams as u32).u32(write).u32(n as u32);
    o.g.dispatch("g_streams", &p, (n * sp.hidden).div_ceil(256) as u32);
    o.g.barrier();
}

pub fn read_head(o: &mut Card, sp: &Spec, x: u64, n: usize) {
    let (w, y) = (o.vector("hc_head_read.weight"), o.s[M].a);
    streams(o, sp, x, w, w, y, y, 0, n);
}

pub fn on_card(o: &mut Card, sp: &Spec, l: usize, n: usize) {
    let c = &sp.delta;
    let (d, vd, kh, js) = (c.d, c.vd, c.kh, c.steps);
    let (qn, kn, vn) = (kh * d, kh * js * d, kh * js * vd);
    let ch = qn + kn + vn;
    let b = |s: &str| format!("blk.{l}.{s}");
    let given = o.few_of(l, n);
    let mix = given.map(|g| g.0).unwrap_or(o.s[U]);
    let m = o.s[M];
    let mut at = 0;
    for (name, rows) in [("attn_q.weight", qn), ("attn_k.weight", kn), ("attn_v.weight", vn)] {
        let w = o.w[&b(name)];
        if n == 1 {
            o.mul(&w, m.a, mix.at(at), 1, w.cols, rows);
        } else {
            o.mul_in(&w, m.a, mix.at(at), n, w.cols, ch);
        }
        at += rows;
    }
    o.mm(&b("attn_gate.weight"), M, GATE, n, false);
    let (al, be) = given.map(|g| (g.1, B { a: g.1.at(super::vk::FEW * kh), o: g.1.o + (super::vk::FEW * kh * 4) as u64, ..g.1 })).unwrap_or((o.s[R], o.s[BA]));
    o.mm_to(&b("ssm_alpha.weight"), M, al, n);
    o.mm_to(&b("ssm_beta.weight"), M, be, n);
    o.g.barrier();
    if o.steps_on(l) {
        o.step_on(sp, l, n, false, 0);
        o.g.barrier();
        say(o, sp, l, n);
        return;
    }
    o.wash(l, ch, c.conv, n, U);
    let heads = kh * (1 + js);
    let p = Push::new().addr(o.s[MIX].a).u32(d as u32).u32(kh as u32).f32(1.0 / (d as f32).sqrt()).u32(heads as u32).u32(ch as u32);
    o.g.dispatch("l2norm_heads", &p, (n * heads) as u32);
    o.g.barrier();
    let st = o.state[l].unwrap();
    let p = Push::new()
        .addr(st.a)
        .addr(o.s[MIX].a)
        .addr(o.s[R].a)
        .addr(o.s[BA].a)
        .addr(o.vector(&b("ssm_a.weight")))
        .addr(o.vector(&b("ssm_dt.bias")))
        .addr(o.s[O].a)
        .u32(d as u32)
        .u32(vd as u32)
        .u32(kh as u32)
        .u32(js as u32)
        .u32(n as u32)
        .u32(ch as u32)
        .addr(st.a);
    o.g.dispatch("g_triple", &p, (kh * vd / 32) as u32);
    o.g.barrier();
    say(o, sp, l, n);
}

fn say(o: &mut Card, sp: &Spec, l: usize, n: usize) {
    let (vd, kh) = (sp.delta.vd, sp.delta.kh);
    let b = |s: &str| format!("blk.{l}.{s}");
    o.ew(Ew { a: GATE, b: O, y: O, len: kh * vd, act: SILU, how: TIMES, ..Default::default() }, n);
    let (out, nw) = (o.s[O].a, o.vector(&b("ssm_norm.weight")));
    let p = Push::new().addr(out).addr(nw).addr(out).u32(vd as u32).u32((kh * vd) as u32).f32(sp.eps);
    o.g.dispatch("rmsnorm", &p, (n * kh) as u32);
    o.g.barrier();
    o.mm(&b("attn_output.weight"), O, Y, n, true);
}
