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
        self.gpus.iter().find(|g| g.discrete).or_else(|| self.gpus.first())
    }

    pub fn compute_gpu(&self) -> Option<&gpu::GpuInfo> {
        self.primary_gpu().filter(|g| (g.discrete || cfg!(all(target_os = "macos", target_arch = "aarch64"))) && std::env::var("LMX_BUILTIN").is_err())
    }

    pub fn shared_gpu(&self) -> Option<&gpu::GpuInfo> {
        self.gpus.iter().find(|g| g.integrated || std::env::var("LMX_BUILTIN").is_ok())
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
