uint lanes(uint nb) {
    if (nb % 64u == 0u) return 64u;
    if (nb % 32u == 0u) return 32u;
    if (nb % 16u == 0u || nb >= 128u) return 16u;
    return 8u;
}

const uint GNL = 5380u;
const uint GMX = 5508u;

bool halves() {
    return KIND == 5u || KIND == 6u || KIND == 10u || KIND == 17u || KIND == 18u;
}

bool plain() {
    return KIND != 3u && KIND != 11u && KIND != 15u && KIND != 17u && KIND != 24u && KIND != 25u;
}

uint less(uint q, uint by) {
    return (q + (0x80808080u - by)) ^ 0x80808080u;
}

uint spread1(uint b) {
    return ((b & 15u) * 0x00204081u) & 0x01010101u;
}

uint spread2(uint b) {
    b &= 0xFFu;
    return (b | (b << 6) | (b << 12) | (b << 18)) & 0x03030303u;
}

uint signed4(uint g, uint s) {
    uint m = spread1(s);
    return (g ^ (m * 0xFFu)) + m;
}

uint pair(U32 grid, uint at, uint i) {
    return (grid.v[at + (i >> 1)] >> (16u * (i & 1u))) & 0xFFFFu;
}

uint looked(U32 grid, uint at, uint q) {
    q = (q | (q >> 4)) & 0x00FF00FFu;
    return pair(grid, at, q & 0xFFu) | (pair(grid, at, q >> 16) << 16);
}

bool coded() {
    return KIND == 0u || (KIND >= 3u && KIND <= 15u) || KIND == 17u || KIND == 18u || KIND >= 22u;
}

void take32(U32 w, F32 sc, U32 grid, uint cols, uint row, uint j, out uint c[8], out vec2 s, out vec2 o) {
    o = vec2(0.0);
    if (KIND == 0u) {
        uint b = row * (cols >> 2) + j * 8u;
        s = vec2(sc.v[row * (cols >> 5) + j]);
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = w.v[b + k];
        return;
    }
    if (KIND == 3u || KIND == 11u) {
        uint i = j & 7u;
        uint base = (row * (cols >> 8) + (j >> 3)) * (KIND == 3u ? 36u : 44u);
        vec2 dm = unpackHalf2x16(w.v[base]);
        uint t = w.v[base + 2u];
        uint scv;
        uint mn;
        uint sh = 8u * (i & 3u);
        if (i < 4u) {
            scv = (w.v[base + 1u] >> sh) & 63u;
            mn = (t >> sh) & 63u;
        } else {
            uint l = w.v[base + 3u] >> sh;
            scv = (l & 15u) | ((w.v[base + 1u] >> (sh + 2u)) & 48u);
            mn = ((l >> 4) & 15u) | ((t >> (sh + 2u)) & 48u);
        }
        s = vec2(dm.x * float(scv));
        o = vec2(dm.y * float(mn));
        uint qb = base + (KIND == 3u ? 4u : 12u) + 8u * (i >> 1);
        uint by = 4u * (i & 1u);
        [[unroll]] for (uint k = 0u; k < 8u; k++) {
            c[k] = (w.v[qb + k] >> by) & 0x0F0F0F0Fu;
            if (KIND == 11u) c[k] |= ((w.v[base + 4u + k] >> i) & 0x01010101u) << 4;
        }
        return;
    }
    if (KIND == 10u) {
        uint i = j & 7u;
        uint hs = i >> 2;
        uint qd = i & 3u;
        uint blk = (row * (cols >> 8) + (j >> 3)) * 210u;
        uint sh = (blk & 3u) * 8u;
        uint la = (blk + 64u * hs + (qd & 1u) * 32u) >> 2;
        uint ha = (blk + 128u + 32u * hs) >> 2;
        uint ql[9];
        uint qh[9];
        [[unroll]] for (uint k = 0u; k < 8u; k++) {
            ql[k] = w.v[la + k];
            qh[k] = w.v[ha + k];
        }
        ql[8] = 0u;
        qh[8] = 0u;
        if (sh != 0u) {
            ql[8] = w.v[la + 8u];
            qh[8] = w.v[ha + 8u];
        }
        uint nsh = qd >= 2u ? 4u : 0u;
        uint hsh = 2u * qd;
        uint sw = rw4(w, blk + 192u + 8u * hs + 2u * qd);
        s = half_at(w, blk + 208u) * vec2(float(int(sw << 24) >> 24), float(int(sw << 16) >> 24));
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = less(((wwin(ql[k], ql[k + 1u], sh) >> nsh) & 0x0F0F0F0Fu) | (((wwin(qh[k], qh[k + 1u], sh) >> hsh) & 0x03030303u) << 4), 0x20202020u);
        return;
    }
    if (KIND == 12u) {
        uint b = (row * (cols >> 5) + j) * 34u;
        s = vec2(half_at(w, b));
        uint a = (b + 2u) >> 2;
        uint sh = ((b + 2u) & 3u) * 8u;
        uint d[9];
        [[unroll]] for (uint k = 0u; k < 8u; k++) d[k] = w.v[a + k];
        d[8] = 0u;
        if (sh != 0u) d[8] = w.v[a + 8u];
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = wwin(d[k], d[k + 1u], sh);
        return;
    }
    if (KIND == 13u || KIND == 14u || (KIND >= 22u && KIND <= 25u)) {
        uint size = KIND == 13u ? 17u : KIND == 14u ? 18u : small_size(KIND);
        uint head = KIND == 13u ? 1u : KIND == 14u || KIND == 22u ? 2u : KIND == 23u ? 6u : KIND == 24u ? 8u : 4u;
        uint b = (row * (cols >> 5) + j) * size;
        float d = KIND == 13u ? e8m0_half(rb(w, b)) : half_at(w, b);
        s = vec2(d);
        if (KIND == 24u || KIND == 25u) o = vec2(-half_at(w, b + 2u));
        uint h = KIND == 23u ? rw4(w, b + 2u) : KIND == 24u ? rw4(w, b + 4u) : 0u;
        [[unroll]] for (uint k = 0u; k < 4u; k++) {
            uint q = rw4(w, b + head + 4u * k);
            if (KIND == 22u || KIND == 13u) {
                uint at = KIND == 22u ? GNL : GMX;
                c[k] = looked(grid, at, q & 0x0F0F0F0Fu);
                c[k + 4u] = looked(grid, at, (q >> 4) & 0x0F0F0F0Fu);
            } else {
                c[k] = (q & 0x0F0F0F0Fu) | (spread1(h >> (4u * k)) << 4);
                c[k + 4u] = ((q >> 4) & 0x0F0F0F0Fu) | (spread1(h >> (16u + 4u * k)) << 4);
                if (KIND == 14u || KIND == 23u) {
                    uint by = KIND == 14u ? 0x08080808u : 0x10101010u;
                    c[k] = less(c[k], by);
                    c[k + 4u] = less(c[k + 4u], by);
                }
            }
        }
        return;
    }
    if (KIND == 17u) {
        uint i = j & 7u;
        uint base = (row * (cols >> 8) + (j >> 3)) * 21u;
        uint t = w.v[base + (i >> 1)] >> (16u * (i & 1u));
        vec2 dm = unpackHalf2x16(w.v[base + 20u]);
        s = dm.x * vec2(float(t & 15u), float((t >> 8) & 15u));
        o = dm.y * vec2(float((t >> 4) & 15u), float((t >> 12) & 15u));
        uint q = base + 4u + (i >> 2) * 8u;
        uint sh = 2u * (i & 3u);
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = (w.v[q + k] >> sh) & 0x03030303u;
        return;
    }
    if (KIND == 18u) {
        uint i = j & 7u;
        uint b = (row * (cols >> 8) + (j >> 3)) * 110u;
        s = vec2(q3k_scale(w, b, 2u * i), q3k_scale(w, b, 2u * i + 1u));
        uint q = b + 32u + (i >> 2) * 32u;
        uint sh = 2u * (i & 3u);
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = less(((rw(w, q + 4u * k) >> sh) & 0x03030303u) | (((rw(w, b + 4u * k) >> i) & 0x01010101u) << 2), 0x04040404u);
        return;
    }
    if (KIND == 26u) {
        uint b = (row * (cols >> 7) + (j >> 2)) * 18u;
        float d = half_at(w, b);
        s = vec2(d);
        uint q = rw4(w, b + 2u + 4u * (j & 3u));
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = less(spread1(q >> (4u * k)) << 1, 0x01010101u);
        return;
    }
    if (KIND == 27u || KIND == 28u) {
        uint b = KIND == 27u ? (row * (cols >> 6) + (j >> 1)) * 18u : (row * (cols >> 7) + (j >> 2)) * 34u;
        float d = half_at(w, b);
        s = vec2(d);
        uint at = b + 2u + 8u * (j & (KIND == 27u ? 1u : 3u));
        uint q0 = rw4(w, at);
        uint q1 = rw4(w, at + 4u);
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = less(spread2((k < 4u ? q0 : q1) >> (8u * (k & 3u))), 0x01010101u);
        return;
    }
    if (KIND == 29u) {
        uint b = (row * (cols >> 7) + (j >> 2)) * 7u;
        float d = unpackHalf2x16(w.v[b + 6u]).y;
        s = vec2(d);
        [[unroll]] for (uint k = 0u; k < 8u; k++) c[k] = less(tri4(w, b, 32u * (j & 3u) + 4u * k), 0x01010101u);
        return;
    }
    uint ib = j & 7u;
    uint blk = (row * (cols >> 8) + (j >> 3)) * iq_bsz(KIND);
    float d = half_at(w, blk);
    if (KIND == 15u) {
        uint h = rh(w, blk + 34u + 2u * ib);
        uint q = rw(w, blk + 2u + 4u * ib);
        s = vec2(d * float(2u * ((h >> 12) & 7u) + 1u));
        o = s * ((h & 0x8000u) != 0u ? 1.125 : 0.875);
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint g = g1s(grid, ((q >> (8u * l)) & 255u) | (((h >> (3u * l)) & 7u) << 8));
            c[2u * l] = spread2(g);
            c[2u * l + 1u] = spread2(g >> 8);
        }
        return;
    }
    if (KIND == 9u) {
        uint shv = rh(w, blk + 2u);
        uint sl = rb(w, blk + 4u + ib / 2u);
        uint ls = ((sl >> (4u * (ib & 1u))) & 15u) | (((shv >> (2u * ib)) & 3u) << 4);
        s = vec2(d * float(int(ls) - 32));
        [[unroll]] for (uint k = 0u; k < 4u; k++) {
            uint q = rw(w, blk + 8u + 16u * ib + 4u * k);
            c[k] = looked(grid, GNL, q & 0x0F0F0F0Fu);
            c[k + 4u] = looked(grid, GNL, (q >> 4) & 0x0F0F0F0Fu);
        }
        return;
    }
    uint lo[4];
    uint hi[4];
    uint sg[4];
    if (KIND == 4u) {
        uint q = rw(w, blk + 2u + 8u * ib);
        uint ss = rw(w, blk + 6u + 8u * ib);
        s = vec2(d * (0.5 + float(ss >> 28)) * 0.25);
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint gi = 2u * ((q >> (8u * l)) & 255u);
            lo[l] = grid.v[gi];
            hi[l] = grid.v[gi + 1u];
            sg[l] = ks((ss >> (7u * l)) & 127u);
        }
    } else if (KIND == 5u) {
        uint q01 = rw(w, blk + 2u + 8u * ib);
        uint q23 = rw(w, blk + 6u + 8u * ib);
        uint t = rb(w, blk + 66u + ib);
        s = d * 0.25 * vec2(0.5 + float(t & 15u), 0.5 + float(t >> 4));
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint qv = ((l < 2u ? q01 : q23) >> (16u * (l & 1u))) & 0xFFFFu;
            uint gi = G2XS + 2u * (qv & 511u);
            lo[l] = grid.v[gi];
            hi[l] = grid.v[gi + 1u];
            sg[l] = ks(qv >> 9);
        }
    } else if (KIND == 6u) {
        uint q = rw(w, blk + 2u + 4u * ib);
        uint sg4 = rw(w, blk + 34u + 4u * ib);
        uint h = rb(w, blk + 66u + ib);
        uint t = rb(w, blk + 74u + ib);
        s = d * 0.25 * vec2(0.5 + float(t & 15u), 0.5 + float(t >> 4));
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uint gi = G2S + 2u * (((q >> (8u * l)) & 255u) | ((h << (8u - 2u * l)) & 0x300u));
            lo[l] = grid.v[gi];
            hi[l] = grid.v[gi + 1u];
            sg[l] = (sg4 >> (8u * l)) & 255u;
        }
    } else {
        uint qa = rw(w, blk + 2u + 8u * ib);
        uint qb = rw(w, blk + 6u + 8u * ib);
        if (KIND == 7u) {
            uint aux = rw(w, blk + 66u + 4u * ib);
            s = vec2(d * (0.5 + float(aux >> 28)) * 0.5);
            [[unroll]] for (uint l = 0u; l < 4u; l++) {
                uint qq = (l < 2u ? qa : qb) >> (16u * (l & 1u));
                lo[l] = grid.v[G3XXS + (qq & 255u)];
                hi[l] = grid.v[G3XXS + ((qq >> 8) & 255u)];
                sg[l] = ks((aux >> (7u * l)) & 127u);
            }
        } else {
            uint h = rb(w, blk + 66u + ib);
            uint sg4 = rw(w, blk + 74u + 4u * ib);
            uint t = rb(w, blk + 106u + ib / 2u);
            s = vec2(d * float(1u + 2u * ((ib & 1u) == 0u ? (t & 15u) : (t >> 4))));
            [[unroll]] for (uint l = 0u; l < 4u; l++) {
                uint qq = (l < 2u ? qa : qb) >> (16u * (l & 1u));
                lo[l] = grid.v[G3S + ((qq & 255u) | ((h << (8u - 2u * l)) & 256u))];
                hi[l] = grid.v[G3S + (((qq >> 8) & 255u) | ((h << (7u - 2u * l)) & 256u))];
                sg[l] = (sg4 >> (8u * l)) & 255u;
            }
        }
    }
    [[unroll]] for (uint l = 0u; l < 4u; l++) {
        c[2u * l] = signed4(lo[l], sg[l]);
        c[2u * l + 1u] = signed4(hi[l], sg[l] >> 4);
    }
}
