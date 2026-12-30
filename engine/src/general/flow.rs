use super::spec::{Ffn, Files, Mix, Norm, Spec};

pub const X: usize = 0;
pub const M: usize = 1;
pub const Y: usize = 2;
pub const Z: usize = 3;
pub const Q: usize = 4;
pub const K: usize = 5;
pub const VAL: usize = 6;
pub const TURN: usize = 7;
pub const GATE: usize = 8;
pub const O: usize = 9;
pub const G: usize = 10;
pub const U: usize = 11;
pub const R: usize = 12;
pub const BA: usize = 13;
pub const MIX: usize = 14;
pub const E: usize = 15;
pub const SLOTS: usize = 16;

pub fn sizes(sp: &Spec, files: &Files) -> [usize; SLOTS] {
    let h = sp.hidden;
    let mut s = [h; SLOTS];
    s[X] = h * sp.streams.max(1);
    let mut put = |k: usize, v: usize| s[k] = s[k].max(v);
    for (l, y) in sp.layers.iter().enumerate() {
        let rows = |n: &str| files.get(&format!("blk.{l}.{n}.weight")).map(|w| w.rows).unwrap_or(0);
        put(Q, rows("attn_q").max(rows("attn_qkv")));
        put(K, rows("attn_k"));
        put(VAL, rows("attn_v"));
        put(TURN, y.nh * y.hd);
        put(GATE, (y.nh * y.hd).max(rows("attn_gate")));
        put(O, (y.nh * y.hd).max(sp.delta.vh * sp.delta.d).max(sp.delta.kh * sp.delta.vd));
        for n in ["ffn_up", "ffn_gate", "ffn_up_shexp", "ffn_gate_shexp"] {
            put(G, rows(n));
            put(U, rows(n));
        }
        put(R, rows("ffn_gate_inp"));
        put(BA, rows("ssm_beta_alpha").max(rows("ssm_beta") + rows("ssm_alpha")));
        let d = &sp.delta;
        put(MIX, (2 * d.kh * d.d + d.vh * d.d).max(rows("attn_q") + rows("attn_k") + rows("attn_v")));
        if y.mix == Mix::Conv {
            put(MIX, 3 * h);
        }
        if y.mix == Mix::Triple {
            let ch = d.kh * (d.d + d.steps * (d.d + d.vd));
            put(MIX, ch);
            put(U, ch);
        }
    }
    s
}

pub struct Ew<'a> {
    pub a: usize,
    pub b: usize,
    pub y: usize,
    pub w: &'a str,
    pub len: usize,
    pub act: u32,
    pub how: u32,
    pub add: bool,
    pub scale: f32,
    pub cap: f32,
}

pub const ALONE: u32 = 0;
pub const TIMES: u32 = 1;
pub const PLUS: u32 = 2;
pub const BIAS: u32 = 3;
pub const EACH: u32 = 4;

impl Default for Ew<'_> {
    fn default() -> Self {
        Ew { a: 0, b: 0, y: 0, w: "", len: 0, act: 0, how: ALONE, add: false, scale: 1.0, cap: 0.0 }
    }
}

pub trait Ops {
    fn has(&self, name: &str) -> bool;
    fn mm(&mut self, w: &str, x: usize, y: usize, n: usize, wait: bool);
    fn ew(&mut self, e: Ew, n: usize);
    fn norm(&mut self, nm: &Norm, x: usize, y: usize, len: usize, eps: f32, n: usize);
    fn attend(&mut self, sp: &Spec, l: usize, pos: usize, n: usize);
    fn conv(&mut self, sp: &Spec, l: usize, n: usize);
    fn delta(&mut self, sp: &Spec, l: usize, n: usize);
    fn moe(&mut self, sp: &Spec, l: usize, n: usize, told: bool) -> Result<(), String>;
    fn side(&mut self, sp: &Spec, l: usize, n: usize);
}

pub fn line<O: Ops>(o: &mut O, name: &str, x: usize, y: usize, len: usize, n: usize, wait: bool) {
    let b = format!("{name}.bias");
    let more = o.has(&b);
    o.mm(&format!("{name}.weight"), x, y, n, wait || more);
    if more {
        o.ew(Ew { a: y, y, w: &b, len, how: BIAS, ..Default::default() }, n);
    }
}

pub fn mixer<O: Ops>(o: &mut O, sp: &Spec, l: usize, pos: usize, n: usize) {
    let y = &sp.layers[l];
    let b = |s: &str| format!("blk.{l}.{s}");
    match y.mix {
        Mix::Attn => {
            line(o, &b("attn_q"), M, Q, y.nh * y.hd, n, y.from.is_some());
            if y.from.is_none() {
                let v = o.has(&b("attn_v.weight"));
                line(o, &b("attn_k"), M, K, y.nkv * y.hd, n, !v);
                if v {
                    line(o, &b("attn_v"), M, VAL, y.nkv * y.hd, n, true);
                } else {
                    o.ew(Ew { a: K, y: VAL, len: y.nkv * y.hd, ..Default::default() }, n);
                }
            }
            o.attend(sp, l, pos, n);
            line(o, &b("attn_output"), O, Y, sp.hidden, n, true);
        }
        Mix::Conv => o.conv(sp, l, n),
        Mix::Delta | Mix::Triple => o.delta(sp, l, n),
        _ => o.ew(Ew { a: M, y: Y, len: sp.hidden, scale: 0.0, ..Default::default() }, n),
    }
}

pub fn dense<O: Ops>(o: &mut O, sp: &Spec, l: usize, end: &str, x: usize, y: usize, n: usize, wide: usize) {
    let b = |s: &str| format!("blk.{l}.{s}{end}");
    if o.has(&format!("{}.weight", b("ffn_gate"))) {
        line(o, &b("ffn_gate"), x, G, wide, n, false);
        line(o, &b("ffn_up"), x, U, wide, n, true);
        o.ew(Ew { a: G, b: U, y: U, len: wide, act: sp.act, how: TIMES, cap: sp.cap, ..Default::default() }, n);
    } else {
        line(o, &b("ffn_up"), x, U, wide, n, true);
        o.ew(Ew { a: U, y: U, len: wide, act: sp.act, cap: sp.cap, ..Default::default() }, n);
    }
    line(o, &b("ffn_down"), U, y, sp.hidden, n, true);
}

fn feed<O: Ops>(o: &mut O, sp: &Spec, l: usize, wide: &dyn Fn(&str) -> usize, y: usize, n: usize) -> Result<(), String> {
    match sp.layers[l].ffn {
        Ffn::Gated | Ffn::Plain => dense(o, sp, l, "", M, y, n, wide("ffn_down")),
        Ffn::Moe if sp.twin => {
            let b = |s: &str| format!("blk.{l}.{s}");
            let rms = |w: String| Norm { w, b: None, center: false };
            let h = sp.hidden;
            dense(o, sp, l, "", M, Y, n, wide("ffn_down"));
            o.norm(&rms(b("post_ffw_norm_1.weight")), Y, Z, h, sp.eps, n);
            o.norm(&rms(String::new()), X, M, h, sp.eps, n);
            o.ew(Ew { a: M, y: M, w: &b("ffn_gate_inp.scale"), len: h, how: EACH, scale: 1.0 / (h as f32).sqrt(), ..Default::default() }, n);
            o.mm(&b("ffn_gate_inp.weight"), M, R, n, true);
            o.norm(&rms(b("pre_ffw_norm_2.weight")), X, M, h, sp.eps, n);
            o.moe(sp, l, n, true)?;
            o.norm(&rms(b("post_ffw_norm_2.weight")), Y, Y, h, sp.eps, n);
            o.ew(Ew { a: Z, y: Y, len: h, add: true, ..Default::default() }, n);
        }
        Ffn::Moe => {
            o.moe(sp, l, n, false)?;
            let sh = format!("blk.{l}.ffn_down_shexp.weight");
            if o.has(&sh) {
                dense(o, sp, l, "_shexp", M, Z, n, wide("ffn_down_shexp"));
                let gate = format!("blk.{l}.ffn_gate_inp_shexp.weight");
                if o.has(&gate) {
                    o.mm(&gate, M, R, n, true);
                    o.ew(Ew { a: R, y: R, len: 1, act: super::spec::SIGMOID, ..Default::default() }, n);
                    o.ew(Ew { a: Z, b: R, y: Z, len: sp.hidden, how: 5, ..Default::default() }, n);
                }
                o.ew(Ew { a: Z, y: Y, len: sp.hidden, add: true, ..Default::default() }, n);
            }
            if y != Y {
                o.ew(Ew { a: Y, y, len: sp.hidden, ..Default::default() }, n);
            }
        }
        Ffn::None => {}
    }
    Ok(())
}

pub fn layer<O: Ops>(o: &mut O, sp: &Spec, l: usize, wide: &dyn Fn(&str) -> usize, pos: usize, n: usize) -> Result<(), String> {
    let y = &sp.layers[l];
    let h = sp.hidden;
    let take = |o: &mut O, nm: &Option<Norm>| match nm {
        Some(nm) => o.norm(nm, X, M, h, sp.eps, n),
        None => o.ew(Ew { a: X, y: M, len: h, ..Default::default() }, n),
    };
    let give = |o: &mut O, s: usize| o.ew(Ew { a: s, y: X, len: h, add: true, scale: sp.res_scale, ..Default::default() }, n);
    take(o, &y.pre);
    mixer(o, sp, l, pos, n);
    if let Some(p) = &y.post {
        o.norm(p, Y, Y, h, sp.post_eps, n);
    }
    if y.ffn == Ffn::None {
        give(o, Y);
        return Ok(());
    }
    if sp.parallel {
        if let Some(nm) = &y.ffn_pre {
            o.ew(Ew { a: Y, y: TURN, len: h, ..Default::default() }, n);
            o.norm(nm, X, M, h, sp.eps, n);
            give(o, TURN);
        } else {
            give(o, Y);
        }
    } else {
        give(o, Y);
        take(o, &y.ffn_pre);
    }
    feed(o, sp, l, wide, Y, n)?;
    if let Some(p) = &y.ffn_post {
        o.norm(p, Y, Y, h, sp.post_eps, n);
    }
    give(o, Y);
    if sp.side > 0 {
        let b = |s: &str| format!("blk.{l}.{s}.weight");
        o.mm(&b("inp_gate"), X, G, n, true);
        o.side(sp, l, n);
        o.mm(&b("proj"), G, Y, n, true);
        o.norm(&Norm { w: b("post_norm"), b: None, center: false }, Y, Y, h, sp.eps, n);
        give(o, Y);
    }
    if y.out_scale != 1.0 {
        o.ew(Ew { a: X, y: X, len: h, scale: y.out_scale, ..Default::default() }, n);
    }
    Ok(())
}
