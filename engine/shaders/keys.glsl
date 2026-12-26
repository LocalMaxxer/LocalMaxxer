shared uint ks[32u * 16u];

void load_keys(uint r0, uint c0) {
    uint i0 = gl_LocalInvocationID.x * 8u;
    uint r = i0 >> 4;
    uint i = r0 + r;
    bool in_win = i < p.nw;
    uint base = 0u;
    if (in_win) base = ((p.top - i) % p.ring) * 256u;
    else if (i < p.nk) base = (p.pick != 0u ? p.sel.v[i - p.nw] : i - p.nw) * 256u;
    [[unroll]] for (uint j = 0u; j < 2u; j++) {
        uint c = (i0 & 15u) + 4u * j;
        uint at = (base + (c0 >> 1) + c) >> 2;
        uvec4 v = uvec4(0u);
        if (i < p.nk) v = in_win ? p.win.v[at] : p.ckv.v[at];
        [[unroll]] for (uint e = 0u; e < 4u; e++) ks[(c + e) * 32u + r] = v[e];
    }
}