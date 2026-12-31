pub mod cpu;
pub mod gpu;
pub mod ram;

use crate::json::Json;

#[derive(Clone)]
pub struct HwReport {
    pub cpu: cpu::CpuInfo,
    pub ram: ram::RamInfo,
    pub gpus: Vec<gpu::GpuInfo>,
    pub gpu_error: Option<String>,
}

impl HwReport {
    pub fn primary_gpu(&self) -> Option<&gpu::GpuInfo> {
        self.gpus
            .iter()
            .find(|g| g.discrete)
            .or_else(|| self.gpus.iter().find(|g| g.integrated))
            .or_else(|| self.gpus.first())
    }

    pub fn compute_gpu(&self) -> Option<&gpu::GpuInfo> {
        if std::env::var("LMX_BUILTIN").is_ok() {
            return None;
        }
        let env = std::env::var("LMX_IGPU").ok();
        self.primary_gpu().filter(|g| gpu_eligible(g, self.ram.total_bytes, env.as_deref()))
    }

    pub fn shared_gpu(&self) -> Option<&gpu::GpuInfo> {
        if std::env::var("LMX_BUILTIN").is_ok() {
            return self.primary_gpu();
        }
        let env = std::env::var("LMX_IGPU").ok();
        if igpu_disabled(env.as_deref()) {
            return None;
        }
        self.gpus.iter().find(|g| g.integrated)
    }

    pub fn to_json(&self) -> Json {
        Json::obj()
            .set("cpu", self.cpu.to_json())
            .set("ram", self.ram.to_json())
            .set("gpus", self.gpus.iter().map(|g| g.to_json()).collect::<Vec<_>>())
            .set("primary_gpu", self.primary_gpu().map(|g| g.index))
            .set("gpu_error", self.gpu_error.clone())
    }
}

#[derive(Clone, Default)]
pub struct BenchReport {
    pub ram_read_gbs: f64,
    pub ram_read_gbs_1t: f64,
    pub ram_threads: usize,
    pub gpu: Option<gpu::GpuBench>,
    pub gpu_error: Option<String>,
}

impl BenchReport {
    pub fn to_json(&self) -> Json {
        Json::obj()
            .set(
                "ram",
                Json::obj()
                    .set("read_gbs", self.ram_read_gbs)
                    .set("read_gbs_1t", self.ram_read_gbs_1t)
                    .set("threads", self.ram_threads),
            )
            .set("gpu", self.gpu.as_ref().map(|g| g.to_json()))
            .set("gpu_error", self.gpu_error.clone())
    }
}

pub fn probe() -> HwReport {
    let cpu = cpu::probe();
    let ram = ram::probe();
    let (gpus, gpu_error) = match gpu::probe() {
        Ok(g) => (g, None),
        Err(e) => (Vec::new(), Some(e)),
    };
    HwReport { cpu, ram, gpus, gpu_error }
}

pub fn bench(hw: &HwReport, mut progress: impl FnMut(&str, f64)) -> BenchReport {
    let mut out = BenchReport::default();
    progress("ram", 0.05);
    let rb = ram::bench(hw.ram.avail_bytes, hw.cpu.topo.physical_cores);
    out.ram_read_gbs = rb.multi_thread_gbs;
    out.ram_read_gbs_1t = rb.single_thread_gbs;
    out.ram_threads = rb.threads;
    progress("gpu", 0.55);
    if let Some(g) = hw.primary_gpu() {
        let usable_mb = g.usable_vram_bytes() >> 20;
        let buf_mb = (usable_mb / 8).clamp(16, 256);
        match gpu::Vk::new().and_then(|vkc| {
            gpu::bench(&vkc, g.index, buf_mb)
        }) {
            Ok(b) => out.gpu = Some(b),
            Err(e) => out.gpu_error = Some(e),
        }
    } else {
        out.gpu_error = Some(hw.gpu_error.clone().unwrap_or_else(|| "no GPU found".into()));
    }
    progress("done", 1.0);
    out
}

fn igpu_disabled(igpu_env: Option<&str>) -> bool {
    matches!(
        igpu_env.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
        Some("0" | "false" | "off" | "no")
    )
}

fn gpu_eligible(g: &gpu::GpuInfo, ram_total_bytes: u64, igpu_env: Option<&str>) -> bool {
    if g.discrete || cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        return true;
    }
    if !g.integrated {
        return false;
    }
    match igpu_env.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("0" | "false" | "off" | "no") => false,
        Some("1" | "true" | "on" | "yes") => true,
        _ => {
            let capable = g.int8_dot_accel || g.coop_matrix_usable();
            let usable = g.usable_vram_bytes();
            let has_memory = ram_total_bytes >= (15u64 << 30) || usable >= (8u64 << 30);
            capable && usable >= (4u64 << 30) && has_memory
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;

    fn igpu(usable_gib: u64, int8_dot: bool, coop: bool) -> gpu::GpuInfo {
        gpu::GpuInfo {
            vendor_id: 0x1002,
            integrated: true,
            vram_bytes: usable_gib * GIB,
            vram_budget_bytes: Some(usable_gib * GIB),
            int8_dot_accel: int8_dot,
            int8_packed_mixed_accel: coop,
            coop_matrix_ext: coop,
            ..Default::default()
        }
    }

    #[test]
    fn capable_igpu_enabled_on_16gb_plus_host() {
        let radeon_780m = igpu(30, true, true);
        assert!(gpu_eligible(&radeon_780m, 47 * GIB, None));
        assert!(!gpu_eligible(&radeon_780m, 47 * GIB, Some("0")));

        let mid_apu = igpu(6, true, false);
        assert!(gpu_eligible(&mid_apu, 16 * GIB, None));
    }

    #[test]
    fn weak_or_low_memory_igpu_falls_back_to_cpu() {
        let old_igpu = igpu(8, false, false);
        assert!(!gpu_eligible(&old_igpu, 32 * GIB, None));
        assert!(gpu_eligible(&old_igpu, 32 * GIB, Some("1")));

        let tiny_vram = igpu(2, true, true);
        assert!(!gpu_eligible(&tiny_vram, 32 * GIB, None));

        let low_ram_laptop = igpu(4, true, false);
        assert!(!gpu_eligible(&low_ram_laptop, 8 * GIB, None));
    }

    #[test]
    fn software_vulkan_device_rejected() {
        let sw = gpu::GpuInfo {
            vram_bytes: 16 * GIB,
            vram_budget_bytes: Some(16 * GIB),
            int8_dot_accel: true,
            ..Default::default()
        };
        assert!(!gpu_eligible(&sw, 32 * GIB, Some("1")));
    }

    #[test]
    fn discrete_gpu_always_eligible() {
        let dgpu = gpu::GpuInfo { discrete: true, vram_bytes: 8 * GIB, ..Default::default() };
        assert!(gpu_eligible(&dgpu, 8 * GIB, Some("0")));
    }

    #[test]
    fn primary_gpu_prefers_integrated_over_llvmpipe() {
        let llvmpipe = gpu::GpuInfo {
            index: 0,
            name: "llvmpipe".into(),
            vram_bytes: 58 * GIB,
            vram_budget_bytes: Some(58 * GIB),
            ..Default::default()
        };
        let mut radeon_860m = igpu(21, true, true);
        radeon_860m.index = 1;
        radeon_860m.name = "AMD Radeon 860M".into();
        let hw = HwReport {
            cpu: cpu::probe(),
            ram: ram::RamInfo { total_bytes: 58 * GIB, installed_bytes: 64 * GIB, avail_bytes: 48 * GIB, modules: Vec::new() },
            gpus: vec![llvmpipe, radeon_860m],
            gpu_error: None,
        };
        assert_eq!(hw.primary_gpu().map(|g| g.index), Some(1));
        assert!(hw.primary_gpu().is_some_and(|g| gpu_eligible(g, hw.ram.total_bytes, None)));
    }
}
