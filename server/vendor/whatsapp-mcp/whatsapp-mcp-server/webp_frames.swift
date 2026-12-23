// Maeve (PATCHES.md): first and middle frame of an animated image (animated WebP) as PNGs via ImageIO.
// usage: swift webp_frames.swift <in> <out-prefix>  → prints <out-prefix>.frame-<n>.png per frame written
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 3, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil) else { exit(1) }
let count = CGImageSourceGetCount(src)
for idx in Set([0, count / 2]).sorted() {
    guard let img = CGImageSourceCreateImageAtIndex(src, idx, nil) else { continue }
    let out = "\(args[2]).frame-\(idx).png"
    guard let dst = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, UTType.png.identifier as CFString, 1, nil) else { continue }
    CGImageDestinationAddImage(dst, img, nil)
    if CGImageDestinationFinalize(dst) { print(out) }
}
