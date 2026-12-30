use crate::iqgrid::*;

pub fn f16_to_f32(h: u16) -> f32 {
    let sign = ((h >> 15) & 1) as u32;
    let exp = ((h >> 10) & 0x1f) as u32;
    let man = (h & 0x3ff) as u32;
    let bits = if exp == 0 {
        if man == 0 {
            sign << 31
        } else {
            let mut e = 127 - 15 + 1;
            let mut m = man;
            while m & 0x400 == 0 {
                m <<= 1;
                e -= 1;
            }
            (sign << 31) | ((e as u32) << 23) | ((m & 0x3ff) << 13)
        }
    } else if exp == 31 {
        (sign << 31) | (0xff << 23) | (man << 13)
    } else {
        (sign << 31) | ((exp + 127 - 15) << 23) | (man << 13)
    };
    f32::from_bits(bits)
}

pub fn bf16_to_f32(b: u16) -> f32 {
    f32::from_bits((b as u32) << 16)
}

#[inline]
fn rd16(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}
#[inline]
fn h(b: &[u8], o: usize) -> f32 {
    f16_to_f32(rd16(b, o))
}

pub const KSIGNS: [u8; 128] = {
    let mut t = [0u8; 128];
    let mut i = 0;
    while i < 128 {
        t[i] = (i as u32 | (((i as u32).count_ones() & 1) << 7)) as u8;
        i += 1;
    }
    t
};

fn ksign(v: u32) -> u8 {
    KSIGNS[(v & 127) as usize]
}

pub const KVALUES_IQ4NL: [i8; 16] = [-127, -104, -83, -65, -49, -35, -22, -10, 1, 13, 25, 38, 53, 69, 89, 113];
pub const KVALUES_MXFP4: [i8; 16] = [0, 1, 2, 3, 4, 6, 8, 12, 0, -1, -2, -3, -4, -6, -8, -12];

pub fn e8m0_half(e: u8) -> f32 {
    if e < 2 { f32::from_bits(0x0020_0000u32 << e) } else { f32::from_bits(((e as u32) - 1) << 23) }
}

#[inline]
fn scale_min_k4(j: usize, q: &[u8]) -> (u8, u8) {
    if j < 4 {
        (q[j] & 63, q[j + 4] & 63)
    } else {
        ((q[j + 4] & 0xF) | ((q[j - 4] >> 6) << 4), (q[j + 4] >> 4) | ((q[j] >> 6) << 4))
    }
}

fn block(ty: u32, b: &[u8], y: &mut [f32]) {
    match ty {
        2 => {
            let d = h(b, 0);
            for j in 0..16 {
                y[j] = d * ((b[2 + j] & 0xF) as i32 - 8) as f32;
                y[j + 16] = d * ((b[2 + j] >> 4) as i32 - 8) as f32;
            }
        }
        3 => {
            let (d, m) = (h(b, 0), h(b, 2));
            for j in 0..16 {
                y[j] = d * (b[4 + j] & 0xF) as f32 + m;
                y[j + 16] = d * (b[4 + j] >> 4) as f32 + m;
            }
        }
        6 => {
            let d = h(b, 0);
            let qh = u32::from_le_bytes([b[2], b[3], b[4], b[5]]);
            for j in 0..16 {
                let h0 = ((qh >> j) << 4) & 0x10;
                let h1 = (qh >> (j + 12)) & 0x10;
                y[j] = d * (((b[6 + j] & 0xF) as u32 | h0) as i32 - 16) as f32;
                y[j + 16] = d * (((b[6 + j] >> 4) as u32 | h1) as i32 - 16) as f32;
            }
        }
        7 => {
            let (d, m) = (h(b, 0), h(b, 2));
            let qh = u32::from_le_bytes([b[4], b[5], b[6], b[7]]);
            for j in 0..16 {
                let h0 = ((qh >> j) << 4) & 0x10;
                let h1 = (qh >> (j + 12)) & 0x10;
                y[j] = d * ((b[8 + j] & 0xF) as u32 | h0) as f32 + m;
                y[j + 16] = d * ((b[8 + j] >> 4) as u32 | h1) as f32 + m;
            }
        }
        8 => {
            let d = h(b, 0);
            for j in 0..32 {
                y[j] = d * (b[2 + j] as i8) as f32;
            }
        }
        41 => {
            let d = h(b, 0);
            for j in 0..128 {
                y[j] = if b[2 + j / 8] >> (j % 8) & 1 != 0 { d } else { -d };
            }
        }
        42 | 142 => {
            let d = h(b, 0);
            for (j, v) in y.iter_mut().enumerate() {
                *v = d * ((b[2 + j / 4] >> (2 * (j % 4)) & 3) as f32 - 1.0);
            }
        }
        143 => {
            let d = h(b, 26);
            for (from, wide, first, many) in [(0, 16, 0, 5), (16, 8, 80, 5), (24, 2, 120, 4)] {
                for m in 0..wide {
                    let mut q = b[from + m];
                    for n in 0..many {
                        y[first + n * wide + m] = d * ((q as u32 * 3 >> 8) as f32 - 1.0);
                        q = q.wrapping_mul(3);
                    }
                }
            }
        }
        39 => {
            let d = e8m0_half(b[0]);
            for j in 0..16 {
                y[j] = d * KVALUES_MXFP4[(b[1 + j] & 0xF) as usize] as f32;
                y[j + 16] = d * KVALUES_MXFP4[(b[1 + j] >> 4) as usize] as f32;
            }
        }
        10 => {
            let (sc, qs) = (&b[0..16], &b[16..80]);
            let (d, dmin) = (h(b, 80), h(b, 82));
            let mut is = 0;
            let mut o = 0;
            for n in 0..2 {
                let q = &qs[n * 32..n * 32 + 32];
                let mut shift = 0;
                for _ in 0..4 {
                    for half in 0..2 {
                        let s = sc[is];
                        is += 1;
                        let (dl, ml) = (d * (s & 0xF) as f32, dmin * (s >> 4) as f32);
                        for l in 0..16 {
                            y[o + l] = dl * ((q[l + 16 * half] >> shift) & 3) as f32 - ml;
                        }
                        o += 16;
                    }
                    shift += 2;
                }
            }
        }
        11 => {
            let (hm, qs, sraw) = (&b[0..32], &b[32..96], &b[96..108]);
            let d = h(b, 108);
            let mut aux = [0u32; 4];
            for i in 0..3 {
                aux[i] = u32::from_le_bytes([sraw[4 * i], sraw[4 * i + 1], sraw[4 * i + 2], sraw[4 * i + 3]]);
            }
            let (k1, k2) = (0x0303_0303u32, 0x0f0f_0f0fu32);
            let tmp = aux[2];
            aux[2] = ((aux[0] >> 4) & k2) | (((tmp >> 4) & k1) << 4);
            aux[3] = ((aux[1] >> 4) & k2) | (((tmp >> 6) & k1) << 4);
            aux[0] = (aux[0] & k2) | ((tmp & k1) << 4);
            aux[1] = (aux[1] & k2) | (((tmp >> 2) & k1) << 4);
            let mut scales = [0i8; 16];
            for i in 0..16 {
                scales[i] = (aux[i / 4] >> (8 * (i % 4))) as u8 as i8;
            }
            let mut m = 1u8;
            let mut is = 0;
            let mut o = 0;
            for n in 0..2 {
                let q = &qs[n * 32..n * 32 + 32];
                let mut shift = 0;
                for _ in 0..4 {
                    for half in 0..2 {
                        let dl = d * (scales[is] as i32 - 32) as f32;
                        is += 1;
                        for l in 0..16 {
                            let k = l + 16 * half;
                            let v = ((q[k] >> shift) & 3) as i32 - if hm[k] & m != 0 { 0 } else { 4 };
                            y[o + l] = dl * v as f32;
                        }
                        o += 16;
                    }
                    shift += 2;
                    m <<= 1;
                }
            }
        }
        12 => {
            let (d, dmin) = (h(b, 0), h(b, 2));
            let sc = &b[4..16];
            let qs = &b[16..144];
            for j in 0..4 {
                let (s1, m1) = scale_min_k4(2 * j, sc);
                let (s2, m2) = scale_min_k4(2 * j + 1, sc);
                let (d1, mm1, d2, mm2) = (d * s1 as f32, dmin * m1 as f32, d * s2 as f32, dmin * m2 as f32);
                let q = &qs[32 * j..32 * j + 32];
                for l in 0..32 {
                    y[64 * j + l] = d1 * (q[l] & 0xF) as f32 - mm1;
                    y[64 * j + 32 + l] = d2 * (q[l] >> 4) as f32 - mm2;
                }
            }
        }
        13 => {
            let (d, dmin) = (h(b, 0), h(b, 2));
            let sc = &b[4..16];
            let qh = &b[16..48];
            let qs = &b[48..176];
            let (mut u1, mut u2) = (1u8, 2u8);
            for j in 0..4 {
                let (s1, m1) = scale_min_k4(2 * j, sc);
                let (s2, m2) = scale_min_k4(2 * j + 1, sc);
                let (d1, mm1, d2, mm2) = (d * s1 as f32, dmin * m1 as f32, d * s2 as f32, dmin * m2 as f32);
                let q = &qs[32 * j..32 * j + 32];
                for l in 0..32 {
                    let lo = (q[l] & 0xF) as u32 + if qh[l] & u1 != 0 { 16 } else { 0 };
                    let hi = (q[l] >> 4) as u32 + if qh[l] & u2 != 0 { 16 } else { 0 };
                    y[64 * j + l] = d1 * lo as f32 - mm1;
                    y[64 * j + 32 + l] = d2 * hi as f32 - mm2;
                }
                u1 <<= 2;
                u2 <<= 2;
            }
        }
        14 => {
            let (ql, qh, sc) = (&b[0..128], &b[128..192], &b[192..208]);
            let d = h(b, 208);
            for n in 0..2 {
                let (ql, qh, sc) = (&ql[64 * n..], &qh[32 * n..], &sc[8 * n..]);
                for l in 0..32 {
                    let is = l / 16;
                    let q1 = ((ql[l] & 0xF) | ((qh[l] & 3) << 4)) as i32 - 32;
                    let q2 = ((ql[l + 32] & 0xF) | (((qh[l] >> 2) & 3) << 4)) as i32 - 32;
                    let q3 = ((ql[l] >> 4) | (((qh[l] >> 4) & 3) << 4)) as i32 - 32;
                    let q4 = ((ql[l + 32] >> 4) | (((qh[l] >> 6) & 3) << 4)) as i32 - 32;
                    let o = 128 * n;
                    y[o + l] = d * (sc[is] as i8) as f32 * q1 as f32;
                    y[o + l + 32] = d * (sc[is + 2] as i8) as f32 * q2 as f32;
                    y[o + l + 64] = d * (sc[is + 4] as i8) as f32 * q3 as f32;
                    y[o + l + 96] = d * (sc[is + 6] as i8) as f32 * q4 as f32;
                }
            }
        }
        20 => {
            let d = h(b, 0);
            for j in 0..16 {
                y[j] = d * KVALUES_IQ4NL[(b[2 + j] & 0xF) as usize] as f32;
                y[j + 16] = d * KVALUES_IQ4NL[(b[2 + j] >> 4) as usize] as f32;
            }
        }
        23 => {
            let d = h(b, 0);
            let sh = rd16(b, 2);
            let sl = &b[4..8];
            let qs = &b[8..136];
            for ib in 0..8 {
                let ls = ((sl[ib / 2] >> (4 * (ib % 2))) & 0xF) as i32 | ((((sh >> (2 * ib)) & 3) as i32) << 4);
                let dl = d * (ls - 32) as f32;
                let q = &qs[16 * ib..16 * ib + 16];
                for j in 0..16 {
                    y[32 * ib + j] = dl * KVALUES_IQ4NL[(q[j] & 0xF) as usize] as f32;
                    y[32 * ib + j + 16] = dl * KVALUES_IQ4NL[(q[j] >> 4) as usize] as f32;
                }
            }
        }
        19 => {
            let d = h(b, 0);
            for ib in 0..8 {
                let qh = rd16(b, 34 + 2 * ib) as usize;
                let delta = if qh & 0x8000 != 0 { -0.125 } else { 0.125 };
                let dl = d * (2 * ((qh >> 12) & 7) + 1) as f32;
                for l in 0..4 {
                    let g = crate::iq1grid::IQ1_PACKED[b[2 + 4 * ib + l] as usize | (((qh >> (3 * l)) & 7) << 8)];
                    for j in 0..8 {
                        y[32 * ib + 8 * l + j] = dl * (((g >> (2 * j)) & 3) as f32 - 1.0 + delta);
                    }
                }
            }
        }
        16 => {
            let d = h(b, 0);
            for ib in 0..8 {
                let q = &b[2 + 8 * ib..10 + 8 * ib];
                let idx = u32::from_le_bytes([q[0], q[1], q[2], q[3]]);
                let ss = u32::from_le_bytes([q[4], q[5], q[6], q[7]]);
                let db = d * (0.5 + (ss >> 28) as f32) * 0.25;
                for l in 0..4 {
                    let g = IQ2XXS_GRID[((idx >> (8 * l)) & 255) as usize].to_le_bytes();
                    let s = ksign((ss >> (7 * l)) & 127);
                    for j in 0..8 {
                        y[32 * ib + 8 * l + j] = db * g[j] as f32 * if s & (1 << j) != 0 { -1.0 } else { 1.0 };
                    }
                }
            }
        }
        17 => {
            let d = h(b, 0);
            let sc = &b[66..74];
            for ib in 0..8 {
                let db = [d * (0.5 + (sc[ib] & 15) as f32) * 0.25, d * (0.5 + (sc[ib] >> 4) as f32) * 0.25];
                for l in 0..4 {
                    let q = rd16(b, 2 + 2 * (4 * ib + l));
                    let g = IQ2XS_GRID[(q & 511) as usize].to_le_bytes();
                    let s = ksign((q >> 9) as u32);
                    for j in 0..8 {
                        y[32 * ib + 8 * l + j] = db[l / 2] * g[j] as f32 * if s & (1 << j) != 0 { -1.0 } else { 1.0 };
                    }
                }
            }
        }
        22 => {
            let d = h(b, 0);
            let (qs, sg, qh, sc) = (&b[2..34], &b[34..66], &b[66..74], &b[74..82]);
            for ib in 0..8 {
                let db = [d * (0.5 + (sc[ib] & 15) as f32) * 0.25, d * (0.5 + (sc[ib] >> 4) as f32) * 0.25];
                for l in 0..4 {
                    let gi = qs[4 * ib + l] as usize | (((qh[ib] as usize) << (8 - 2 * l)) & 0x300);
                    let g = IQ2S_GRID[gi].to_le_bytes();
                    let s = sg[4 * ib + l];
                    for j in 0..8 {
                        y[32 * ib + 8 * l + j] = db[l / 2] * g[j] as f32 * if s & (1 << j) != 0 { -1.0 } else { 1.0 };
                    }
                }
            }
        }
        18 => {
            let d = h(b, 0);
            let (qs, sas) = (&b[2..66], &b[66..98]);
            for ib in 0..8 {
                let aux = u32::from_le_bytes([sas[4 * ib], sas[4 * ib + 1], sas[4 * ib + 2], sas[4 * ib + 3]]);
                let db = d * (0.5 + (aux >> 28) as f32) * 0.5;
                for l in 0..4 {
                    let s = ksign((aux >> (7 * l)) & 127);
                    let g1 = IQ3XXS_GRID[qs[8 * ib + 2 * l] as usize].to_le_bytes();
                    let g2 = IQ3XXS_GRID[qs[8 * ib + 2 * l + 1] as usize].to_le_bytes();
                    for j in 0..4 {
                        y[32 * ib + 8 * l + j] = db * g1[j] as f32 * if s & (1 << j) != 0 { -1.0 } else { 1.0 };
                        y[32 * ib + 8 * l + 4 + j] = db * g2[j] as f32 * if s & (1 << (j + 4)) != 0 { -1.0 } else { 1.0 };
                    }
                }
            }
        }
        21 => {
            let d = h(b, 0);
            let (qs, qh, sg, sc) = (&b[2..66], &b[66..74], &b[74..106], &b[106..110]);
            for ib in 0..8 {
                let nib = if ib % 2 == 0 { sc[ib / 2] & 15 } else { sc[ib / 2] >> 4 };
                let db = d * (1 + 2 * nib as i32) as f32;
                for l in 0..4 {
                    let h0 = qh[ib] as usize;
                    let g1 = IQ3S_GRID[qs[8 * ib + 2 * l] as usize | ((h0 << (8 - 2 * l)) & 256)].to_le_bytes();
                    let g2 = IQ3S_GRID[qs[8 * ib + 2 * l + 1] as usize | ((h0 << (7 - 2 * l)) & 256)].to_le_bytes();
                    let s = sg[4 * ib + l];
                    for j in 0..4 {
                        y[32 * ib + 8 * l + j] = db * g1[j] as f32 * if s & (1 << j) != 0 { -1.0 } else { 1.0 };
                        y[32 * ib + 8 * l + 4 + j] = db * g2[j] as f32 * if s & (1 << (j + 4)) != 0 { -1.0 } else { 1.0 };
                    }
                }
            }
        }
        _ => unreachable!("checked by dequantize"),
    }
}

pub fn supported(ty: u32) -> bool {
    matches!(ty, 0 | 1 | 30 | 2 | 3 | 6 | 7 | 8 | 10 | 11 | 12 | 13 | 14 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 39 | 41 | 42 | 142 | 143)
}

pub fn dequantize(ty: u32, src: &[u8], n: usize, out: &mut [f32]) -> Result<(), String> {
    let (name, blk, bsz) = crate::gguf::type_info(ty).ok_or(format!("unknown type {ty}"))?;
    if !supported(ty) {
        return Err(format!("{name} is not supported yet"));
    }
    let (blk, bsz) = (blk as usize, bsz as usize);
    if n % blk != 0 || src.len() < n / blk * bsz || out.len() < n {
        return Err(format!("{name}: bad sizes (n={n}, src={}, out={})", src.len(), out.len()));
    }
    match ty {
        0 => {
            for i in 0..n {
                out[i] = f32::from_le_bytes([src[4 * i], src[4 * i + 1], src[4 * i + 2], src[4 * i + 3]]);
            }
        }
        1 => {
            for i in 0..n {
                out[i] = f16_to_f32(rd16(src, 2 * i));
            }
        }
        30 => {
            for i in 0..n {
                out[i] = bf16_to_f32(rd16(src, 2 * i));
            }
        }
        _ => {
            for (bi, chunk) in src.chunks_exact(bsz).take(n / blk).enumerate() {
                block(ty, chunk, &mut out[bi * blk..(bi + 1) * blk]);
            }
        }
    }
    Ok(())
}

pub struct Stats {
    pub n: usize,
    pub min: f32,
    pub max: f32,
    pub mean: f64,
    pub std: f64,
    pub non_finite: usize,
}

pub fn stats(v: &[f32]) -> Stats {
    let mut s = Stats { n: v.len(), min: f32::INFINITY, max: f32::NEG_INFINITY, mean: 0.0, std: 0.0, non_finite: 0 };
    let (mut sum, mut sq) = (0f64, 0f64);
    for &x in v {
        if !x.is_finite() {
            s.non_finite += 1;
            continue;
        }
        s.min = s.min.min(x);
        s.max = s.max.max(x);
        sum += x as f64;
        sq += (x as f64) * (x as f64);
    }
    let m = (v.len() - s.non_finite).max(1) as f64;
    s.mean = sum / m;
    s.std = (sq / m - s.mean * s.mean).max(0.0).sqrt();
    s
}
