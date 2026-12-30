pub const BANDS: usize = 24;

struct Band {
    b0: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
    energy: f32,
}

impl Band {
    fn new(frequency: f32, sample_rate: f32) -> Self {
        let angle = std::f32::consts::TAU * frequency / sample_rate;
        let alpha = angle.sin() / 4.8;
        let scale = (1.0 + alpha).recip();
        Self {
            b0: alpha * scale,
            a1: -2.0 * angle.cos() * scale,
            a2: (1.0 - alpha) * scale,
            z1: 0.0,
            z2: 0.0,
            energy: 0.0,
        }
    }

    fn push(&mut self, sample: f32) {
        let output = self.b0 * sample + self.z1;
        self.z1 = self.z2 - self.a1 * output;
        self.z2 = -self.b0 * sample - self.a2 * output;
        self.energy += output * output;
    }

    fn level(&mut self, frames: u32) -> f32 {
        let mean_square = std::mem::take(&mut self.energy) / frames as f32;
        let decibels = 10.0 * mean_square.max(1e-12).log10();
        ((decibels + 54.0) / 54.0).clamp(0.0, 1.0)
    }

    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
        self.energy = 0.0;
    }
}

pub struct Spectrum {
    bands: [Band; BANDS],
    levels: [f32; BANDS],
    channels: u16,
    channel: u16,
    frame: f32,
    frames: u32,
    window: u32,
}

impl Spectrum {
    pub fn new(sample_rate: u32, channels: u16) -> Self {
        let high = (sample_rate as f32 * 0.42).min(12_500.0);
        let low = (high / 2.0).min(55.0);
        Self {
            bands: std::array::from_fn(|index| {
                let fraction = index as f32 / (BANDS - 1) as f32;
                Band::new(low * (high / low).powf(fraction), sample_rate as f32)
            }),
            levels: [0.0; BANDS],
            channels,
            channel: 0,
            frame: 0.0,
            frames: 0,
            window: (sample_rate / 50).max(1),
        }
    }

    pub fn push(&mut self, sample: f32) -> Option<[f32; BANDS]> {
        if sample.is_finite() {
            self.frame += sample.clamp(-1.0, 1.0);
        }
        self.channel += 1;
        if self.channel < self.channels {
            return None;
        }
        let sample = std::mem::take(&mut self.frame) / f32::from(self.channels);
        self.channel = 0;
        for band in &mut self.bands {
            band.push(sample);
        }
        self.frames += 1;
        if self.frames < self.window {
            return None;
        }
        for (band, level) in self.bands.iter_mut().zip(&mut self.levels) {
            let target = band.level(self.frames);
            let smoothing = if target > *level { 0.72 } else { 0.25 };
            *level += (target - *level) * smoothing;
        }
        self.frames = 0;
        Some(self.levels)
    }

    pub fn reset(&mut self) {
        self.channel = 0;
        self.frame = 0.0;
        self.frames = 0;
        self.levels.fill(0.0);
        for band in &mut self.bands {
            band.reset();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(frequency: f32) -> [f32; BANDS] {
        let mut spectrum = Spectrum::new(48_000, 2);
        let mut levels = [0.0; BANDS];
        for index in 0..24_000 {
            let sample = 0.35 * (std::f32::consts::TAU * frequency * index as f32 / 48_000.0).sin();
            assert!(spectrum.push(sample).is_none());
            if let Some(bands) = spectrum.push(sample) {
                levels = bands;
            }
        }
        levels
    }

    #[test]
    fn different_tones_peak_in_different_bands() {
        let bass = tone(100.0);
        let treble = tone(4_000.0);
        assert!(bass[2] > bass[18] + 0.35, "{bass:?}");
        assert!(treble[18] > treble[2] + 0.35, "{treble:?}");
    }

    #[test]
    fn silence_and_seek_reset_have_no_energy() {
        let mut spectrum = Spectrum::new(48_000, 1);
        for _ in 0..4_000 {
            spectrum.push(0.5);
        }
        spectrum.reset();
        for _ in 0..959 {
            assert!(spectrum.push(0.0).is_none());
        }
        assert_eq!(spectrum.push(0.0), Some([0.0; BANDS]));
    }
}
