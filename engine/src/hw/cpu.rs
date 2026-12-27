use crate::json::Json;
use crate::os;
#[cfg(target_arch = "x86_64")]
use std::arch::x86_64::{__cpuid, __cpuid_count};

#[derive(Clone)]
pub struct CpuInfo {
    pub vendor: String,
    pub brand: String,
    pub topo: os::CpuTopology,
    pub avx2: bool,
    pub fma: bool,
    pub f16c: bool,
    pub avx512f: bool,
    pub avx512bw: bool,
    pub avx512vnni: bool,
    pub avx_vnni: bool,
}

impl CpuInfo {
    pub fn kernel_path(&self) -> &'static str {
        if self.avx512f && self.avx512bw && self.avx512vnni {
            "avx512-vnni"
        } else if self.avx2 && self.avx_vnni {
            "avx-vnni"
        } else if self.avx2 && self.fma {
            "avx2"
        } else if cfg!(target_arch = "aarch64") {
            "neon"
        } else {
            "scalar"
        }
    }

    pub fn compute_threads(&self) -> u32 {
        self.topo.perf_cores.max(1)
    }

    pub fn to_json(&self) -> Json {
        Json::obj()
            .set("vendor", &self.vendor)
            .set("brand", &self.brand)
            .set("physical_cores", self.topo.physical_cores)
            .set("logical_processors", self.topo.logical_processors)
            .set("perf_cores", self.topo.perf_cores)
            .set("efficiency_cores", self.topo.efficiency_cores)
            .set("smt", self.topo.smt)
            .set("l2_mb", self.topo.l2_bytes_total as f64 / 1048576.0)
            .set("l3_mb", self.topo.l3_bytes_total as f64 / 1048576.0)
            .set(
                "isa",
                Json::obj()
                    .set("avx2", self.avx2)
                    .set("fma", self.fma)
                    .set("f16c", self.f16c)
                    .set("avx512f", self.avx512f)
                    .set("avx512bw", self.avx512bw)
                    .set("avx512_vnni", self.avx512vnni)
                    .set("avx_vnni", self.avx_vnni),
            )
            .set("kernel_path", self.kernel_path())
            .set("compute_threads", self.compute_threads())
    }
}

#[cfg(target_arch = "x86_64")]
fn regs_to_string(regs: &[u32]) -> String {
    let bytes: Vec<u8> = regs.iter().flat_map(|r| r.to_le_bytes()).collect();
    String::from_utf8_lossy(&bytes).trim_matches(char::from(0)).trim().to_string()
}

#[cfg(target_arch = "aarch64")]
pub fn probe() -> CpuInfo {
    CpuInfo {
        vendor: if cfg!(target_os = "macos") { "Apple".into() } else { "ARM".into() },
        brand: os::cpu_brand().unwrap_or_else(|| "Unknown CPU".into()),
        topo: os::cpu_topology().unwrap_or_default(),
        avx2: false,
        fma: false,
        f16c: false,
        avx512f: false,
        avx512bw: false,
        avx512vnni: false,
        avx_vnni: false,
    }
}

#[cfg(target_arch = "x86_64")]
#[allow(unused_unsafe)]
pub fn probe() -> CpuInfo {
    let (vendor, brand, leaf7_1_eax, leaf7_ecx) = unsafe {
        let l0 = __cpuid(0);
        let vendor = regs_to_string(&[l0.ebx, l0.edx, l0.ecx]);
        let max_ext = __cpuid(0x8000_0000).eax;
        let brand = if max_ext >= 0x8000_0004 {
            let a = __cpuid(0x8000_0002);
            let b = __cpuid(0x8000_0003);
            let c = __cpuid(0x8000_0004);
            regs_to_string(&[a.eax, a.ebx, a.ecx, a.edx, b.eax, b.ebx, b.ecx, b.edx, c.eax, c.ebx, c.ecx, c.edx])
        } else {
            "Unknown CPU".to_string()
        };
        let (l71, l7c) = if l0.eax >= 7 {
            (__cpuid_count(7, 1).eax, __cpuid_count(7, 0).ecx)
        } else {
            (0, 0)
        };
        (vendor, brand, l71, l7c)
    };

    let avx2 = is_x86_feature_detected!("avx2");
    let avx512f = is_x86_feature_detected!("avx512f");
    CpuInfo {
        vendor,
        brand,
        topo: os::cpu_topology().unwrap_or_default(),
        avx2,
        fma: is_x86_feature_detected!("fma"),
        f16c: is_x86_feature_detected!("f16c"),
        avx512f,
        avx512bw: is_x86_feature_detected!("avx512bw"),
        avx512vnni: avx512f && (leaf7_ecx >> 11) & 1 == 1,
        avx_vnni: avx2 && (leaf7_1_eax >> 4) & 1 == 1,
    }
}
