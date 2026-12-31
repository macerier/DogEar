//! Looking through bytes, sixteen at a time where the processor can.

/// Finds `needle`, taking an ASCII letter of it (which must be small) for the capital too.
#[derive(Debug, Clone)]
pub(super) struct Finder {
    needle: Vec<u8>,
}

fn case_bit(b: u8) -> u8 {
    if b.is_ascii_lowercase() {
        0x20
    } else {
        0
    }
}

impl Finder {
    pub fn new(needle: &[u8]) -> Self {
        assert!(!needle.is_empty());
        Self {
            needle: needle.to_vec(),
        }
    }

    pub fn len(&self) -> usize {
        self.needle.len()
    }

    fn at(&self, hay: &[u8], at: usize) -> bool {
        hay[at..at + self.len()]
            .iter()
            .zip(&self.needle)
            .all(|(h, n)| h | case_bit(*n) == *n)
    }

    /// The first match that starts at `from` or later.
    pub fn find(&self, hay: &[u8], from: usize) -> Option<usize> {
        let end = (hay.len() + 1).checked_sub(self.len())?;
        #[allow(unused_mut)]
        let mut at = from;
        #[cfg(target_arch = "x86_64")]
        {
            use std::arch::x86_64::*;
            let (first, last) = (self.needle[0], self.needle[self.len() - 1]);
            // SAFETY: SSE2 is part of x86_64, and both loads end inside `hay`: the
            // later one at `at + len - 1 + 16`, which is at most `end + len - 1`.
            unsafe {
                let splat = |b: u8| _mm_set1_epi8(b as i8);
                let (want_first, want_last) = (splat(first), splat(last));
                let (bit_first, bit_last) = (splat(case_bit(first)), splat(case_bit(last)));
                while at + 16 <= end {
                    let load = |i: usize| _mm_loadu_si128(hay.as_ptr().add(i).cast());
                    let a = _mm_cmpeq_epi8(_mm_or_si128(load(at), bit_first), want_first);
                    let b = _mm_or_si128(load(at + self.len() - 1), bit_last);
                    let b = _mm_cmpeq_epi8(b, want_last);
                    let mut mask = _mm_movemask_epi8(_mm_and_si128(a, b)) as u32;
                    while mask != 0 {
                        let found = at + mask.trailing_zeros() as usize;
                        if self.at(hay, found) {
                            return Some(found);
                        }
                        mask &= mask - 1;
                    }
                    at += 16;
                }
            }
        }
        (at..end).find(|i| self.at(hay, *i))
    }
}

/// Calls `take` with the place of every byte that is not ASCII or is a backslash, until
/// it says to stop.
pub(super) fn odd_bytes(hay: &[u8], mut take: impl FnMut(usize) -> bool) {
    #[allow(unused_mut)]
    let mut at = 0;
    #[cfg(target_arch = "x86_64")]
    {
        use std::arch::x86_64::*;
        while at + 16 <= hay.len() {
            // SAFETY: SSE2 is part of x86_64 and the load ends inside `hay`.
            let mut mask = unsafe {
                let chunk = _mm_loadu_si128(hay.as_ptr().add(at).cast());
                let slash = _mm_cmpeq_epi8(chunk, _mm_set1_epi8(b'\\' as i8));
                _mm_movemask_epi8(_mm_or_si128(chunk, slash)) as u32
            };
            while mask != 0 {
                if !take(at + mask.trailing_zeros() as usize) {
                    return;
                }
                mask &= mask - 1;
            }
            at += 16;
        }
    }
    for (i, b) in hay.iter().enumerate().skip(at) {
        if (!b.is_ascii() || *b == b'\\') && !take(i) {
            return;
        }
    }
}
