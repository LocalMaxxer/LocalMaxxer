use std::collections::VecDeque;

const LIKE: f32 = 0.55;
const CHAIN: usize = 4;
const BACK: usize = 3;
const SHORT: usize = 4;

#[derive(Clone, Default)]
pub struct Remark {
    now: Vec<u32>,
    last: VecDeque<Vec<u32>>,
    begun: usize,
    chain: usize,
    first: usize,
}

fn alike(a: &[u32], b: &[u32]) -> f32 {
    let mut rest = b.to_vec();
    let same = a.iter().filter(|k| rest.iter().position(|r| r == *k).map(|i| rest.swap_remove(i)).is_some()).count();
    same as f32 / a.len().max(b.len()).max(1) as f32
}

impl Remark {
    pub fn note(&mut self, k: u32, at: usize, ends: bool) {
        if self.now.is_empty() {
            self.begun = at;
        }
        self.now.push(k);
        if !ends {
            return;
        }
        let line = std::mem::take(&mut self.now);
        if line.len() < SHORT {
            return;
        }
        if self.last.iter().any(|l| alike(l, &line) >= LIKE) {
            if self.chain == 0 {
                self.first = self.begun;
            }
            self.chain += 1;
        } else {
            self.chain = 0;
        }
        self.last.push_back(line);
        if self.last.len() > BACK {
            self.last.pop_front();
        }
    }

    pub fn rambles(&self) -> Option<usize> {
        (self.chain >= CHAIN).then_some(self.first)
    }
}
