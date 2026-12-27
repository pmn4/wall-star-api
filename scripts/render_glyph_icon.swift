#!/usr/bin/env swift
/// Rasterize ✪ (U+272A) at exact pixel dimensions (no Retina 2× drift).
import AppKit
import Foundation

guard CommandLine.arguments.count >= 3 else {
    fputs("usage: render_glyph_icon.swift <px> <out.png>\n", stderr)
    exit(1)
}

let px = Int(CommandLine.arguments[1]) ?? 1024
let outPath = CommandLine.arguments[2]
let glyph = "\u{272A}"

let bg = NSColor(
    srgbRed: 0x09 / 255.0,
    green: 0x06 / 255.0,
    blue: 0x0E / 255.0,
    alpha: 1.0
)
let fg = NSColor(
    srgbRed: 0xE8 / 255.0,
    green: 0x2A / 255.0,
    blue: 0x8C / 255.0,
    alpha: 1.0
)

guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: px,
    pixelsHigh: px,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else {
    fputs("bitmap alloc failed\n", stderr)
    exit(2)
}

rep.size = NSSize(width: px, height: px)

let graphics = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = graphics

bg.setFill()
NSBezierPath(rect: NSRect(x: 0, y: 0, width: px, height: px)).fill()

let fontSize = CGFloat(px) * 0.72
let font = NSFont.systemFont(ofSize: fontSize, weight: .bold)
let attrs: [NSAttributedString.Key: Any] = [
    .font: font,
    .foregroundColor: fg,
]
let attributed = NSAttributedString(string: glyph, attributes: attrs)
let textSize = attributed.size()
let drawX = (CGFloat(px) - textSize.width) / 2.0
let drawY = (CGFloat(px) - textSize.height) / 2.0
attributed.draw(in: NSRect(x: drawX, y: drawY, width: textSize.width, height: textSize.height))

NSGraphicsContext.restoreGraphicsState()

guard let png = rep.representation(using: .png, properties: [:]) else {
    fputs("failed to encode PNG\n", stderr)
    exit(3)
}

do {
    try png.write(to: URL(fileURLWithPath: outPath))
} catch {
    fputs("write failed: \(error)\n", stderr)
    exit(4)
}