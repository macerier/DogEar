//! How many sessions wait, as the window title and as the small image over the taskbar icon.
//! The image is drawn here, at the size the screen shows it, so that no file of each is needed.

/// The colours the page uses for the same things.
const WAITING: [u8; 3] = [0xe8, 0xb0, 0x4a];
const ASKING: [u8; 3] = [0xff, 0x7d, 0x4d];
/// The digits, and the ring that sets the disc apart from the icon under it.
const INK: [u8; 3] = [0x10, 0x11, 0x14];
/// Samples per pixel and direction.
const SAMPLES: u32 = 4;

type Point = (f32, f32);
type Line = &'static [Point];

/// The digits as strokes in a box 4 wide and 8 high.
const DIGITS: [&[Line]; 9] = [
    &[
        &[(0.2, 1.8), (2.0, 0.0), (2.0, 8.0)],
        &[(0.0, 8.0), (4.0, 8.0)],
    ],
    &[&[
        (0.0, 1.8),
        (0.6, 0.5),
        (2.0, 0.0),
        (3.4, 0.5),
        (4.0, 1.8),
        (3.5, 3.3),
        (0.0, 8.0),
        (4.0, 8.0),
    ]],
    &[&[
        (0.0, 0.6),
        (2.0, 0.0),
        (3.5, 0.5),
        (4.0, 1.9),
        (3.4, 3.3),
        (1.6, 3.9),
        (3.4, 4.5),
        (4.0, 6.1),
        (3.4, 7.5),
        (2.0, 8.0),
        (0.0, 7.4),
    ]],
    &[&[(3.0, 8.0), (3.0, 0.0), (0.0, 5.5), (4.0, 5.5)]],
    &[&[
        (3.7, 0.0),
        (0.4, 0.0),
        (0.2, 3.7),
        (2.0, 3.1),
        (3.4, 3.6),
        (4.0, 5.4),
        (3.4, 7.3),
        (1.9, 8.0),
        (0.0, 7.5),
    ]],
    &[&[
        (3.4, 0.1),
        (1.6, 0.6),
        (0.4, 2.4),
        (0.0, 4.8),
        (0.5, 7.1),
        (2.0, 8.0),
        (3.5, 7.2),
        (4.0, 5.7),
        (3.5, 4.2),
        (2.0, 3.6),
        (0.2, 4.6),
    ]],
    &[&[(0.0, 0.0), (4.0, 0.0), (1.4, 8.0)]],
    &[
        &[
            (2.0, 0.0),
            (3.4, 0.5),
            (3.7, 2.0),
            (3.1, 3.3),
            (2.0, 3.8),
            (0.9, 3.3),
            (0.3, 2.0),
            (0.6, 0.5),
            (2.0, 0.0),
        ],
        &[
            (2.0, 3.8),
            (3.4, 4.4),
            (4.0, 5.9),
            (3.4, 7.4),
            (2.0, 8.0),
            (0.6, 7.4),
            (0.0, 5.9),
            (0.6, 4.4),
            (2.0, 3.8),
        ],
    ],
    &[&[
        (0.6, 7.9),
        (2.4, 7.4),
        (3.6, 5.6),
        (4.0, 3.2),
        (3.5, 0.9),
        (2.0, 0.0),
        (0.5, 0.8),
        (0.0, 2.3),
        (0.5, 3.8),
        (2.0, 4.4),
        (3.8, 3.4),
    ]],
];

/// The title of the window.
pub fn title(waiting: u32) -> String {
    match waiting {
        0 => "DogEar".into(),
        n => format!("({n}) DogEar"),
    }
}

/// The side of the image: 16 pixels at 100%, more on a scaled screen.
pub fn size(scale: f64) -> u32 {
    (16.0 * scale).round().clamp(16.0, 64.0) as u32
}

/// A disc with the number, `9+` above nine, as RGBA rows of `size` pixels.
pub fn draw(waiting: u32, asking: bool, size: u32) -> Vec<u8> {
    let disc = if asking { ASKING } else { WAITING };
    let (strokes, half) = glyphs(waiting);
    // Everything is laid out on a square of 16.
    let step = 16.0 / (size * SAMPLES) as f32;
    let mut image = Vec::with_capacity((size * size * 4) as usize);
    for y in 0..size {
        for x in 0..size {
            let (mut covered, mut sum) = (0u32, [0u32; 3]);
            for sy in 0..SAMPLES {
                for sx in 0..SAMPLES {
                    let at = (
                        ((x * SAMPLES + sx) as f32 + 0.5) * step,
                        ((y * SAMPLES + sy) as f32 + 0.5) * step,
                    );
                    let from_centre = (at.0 - 8.0).hypot(at.1 - 8.0);
                    if from_centre > 8.0 {
                        continue;
                    }
                    let ink =
                        from_centre > 7.4 || strokes.iter().any(|&(a, b)| near(at, a, b, half));
                    let colour = if ink { INK } else { disc };
                    covered += 1;
                    for (total, part) in sum.iter_mut().zip(colour) {
                        *total += u32::from(part);
                    }
                }
            }
            let colour = sum.map(|total| (total / covered.max(1)) as u8);
            let alpha = (covered * 255 / (SAMPLES * SAMPLES)) as u8;
            image.extend_from_slice(&[colour[0], colour[1], colour[2], alpha]);
        }
    }
    image
}

/// The segments of what is written on the square of 16, and half their width.
fn glyphs(waiting: u32) -> (Vec<(Point, Point)>, f32) {
    let mut segments = Vec::new();
    // The strokes are thin for the size of the digits, so that 3, 6 and 8 stay open at 16 pixels.
    let mut place = |lines: &[Line], (left, top): Point, (width, height): Point| {
        for line in lines {
            let points: Vec<Point> = line
                .iter()
                .map(|&(x, y)| (left + x / 4.0 * width, top + y / 8.0 * height))
                .collect();
            segments.extend(points.windows(2).map(|pair| (pair[0], pair[1])));
        }
    };
    let half = if waiting > 9 {
        place(DIGITS[8], (3.2, 4.0), (3.4, 8.0));
        let plus: [Line; 2] = [&[(0.0, 4.0), (4.0, 4.0)], &[(2.0, 2.0), (2.0, 6.0)]];
        place(&plus, (9.2, 4.0), (3.6, 8.0));
        0.7
    } else {
        let digit = waiting.clamp(1, 9) as usize - 1;
        place(DIGITS[digit], (5.5, 3.5), (5.0, 9.0));
        0.85
    };
    (segments, half)
}

fn near(at: Point, a: Point, b: Point, limit: f32) -> bool {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dy * dy;
    let along = if length > 0.0 {
        (((at.0 - a.0) * dx + (at.1 - a.1) * dy) / length).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (at.0 - a.0 - along * dx).hypot(at.1 - a.1 - along * dy) <= limit
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel(image: &[u8], size: u32, x: u32, y: u32) -> [u8; 4] {
        let at = ((y * size + x) * 4) as usize;
        image[at..at + 4].try_into().unwrap()
    }

    #[test]
    fn the_title_carries_the_number_and_is_plain_without_one() {
        assert_eq!(title(0), "DogEar");
        assert_eq!(title(2), "(2) DogEar");
        assert_eq!(title(14), "(14) DogEar");
    }

    #[test]
    fn the_image_is_as_large_as_the_screen_shows_it() {
        let sizes = [1.0, 1.25, 1.5, 2.0, 0.5, 9.0].map(size);
        assert_eq!(sizes, [16, 20, 24, 32, 16, 64]);
    }

    #[test]
    fn a_disc_of_the_colour_of_what_waits_with_nothing_in_the_corners() {
        for size in [16, 20, 24, 32] {
            for (asking, colour) in [(false, WAITING), (true, ASKING)] {
                let image = draw(3, asking, size);
                assert_eq!(image.len(), (size * size * 4) as usize);
                assert_eq!(pixel(&image, size, 0, 0)[3], 0);
                let left = pixel(&image, size, size / 8, size / 2);
                assert_eq!(left, [colour[0], colour[1], colour[2], 255], "{size}");
            }
        }
    }

    #[test]
    fn every_number_up_to_nine_has_a_shape_of_its_own_and_all_above_share_one() {
        for size in [16, 24] {
            let mut images: Vec<_> = (1..=10).map(|n| draw(n, false, size)).collect();
            assert_eq!(draw(10, false, size), draw(250, false, size));
            images.sort();
            images.dedup();
            assert_eq!(images.len(), 10);
        }
    }

    #[test]
    fn the_loops_of_a_digit_stay_open_at_the_smallest_size() {
        // Inside the two loops of the 8 the disc shows.
        let image = draw(8, false, 16);
        for y in [5, 10] {
            let [red, green, ..] = pixel(&image, 16, 7, y);
            assert!(red > 150 && green > 110, "{y}: {red} {green}");
        }
    }
}
