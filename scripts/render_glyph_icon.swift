#!/usr/bin/env swift
/// Rasterize ✪ (U+272A) with AppKit — matches iOS SwiftUI system font drawing.
import AppKit
import Foundation

guard CommandLine.arguments.count >= 3 else {
    fputs("usage: render_glyph_icon.swift <px> <out.png>\n", stderr)
    exit(1)
}

let px = CGFloat(Int(CommandLine.arguments[1]) ?? 1024)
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

let fontSize = px * 0.72
let font = NSFont.systemFont(ofSize: fontSize, weight: .bold)
let attrs: [NSAttributedString.Key: Any] = [
    .font: font,
    .foregroundColor: fg,
]
let attributed = NSAttributedString(string: glyph, attributes: attrs)
let textSize = attributed.size()

let image = NSImage(size: NSSize(width: px, height: px))
image.lockFocus()
bg.setFill()
NSBezierPath(rect: NSRect(x: 0, y: 0, width: px, height: px)).fill()

let drawX = (px - textSize.width) / 2.0
let drawY = (px - textSize.height) / 2.0
attributed.draw(in: NSRect(x: drawX, y: drawY, width: textSize.width, height: textSize.height))
image.unlockFocus()

guard
    let tiff = image.tiffRepresentation,
    let rep = NSBitmapImageRep(data: tiff),
    let png = rep.representation(using: .png, properties: [:])
else {
    fputs("failed to encode PNG\n", stderr)
    exit(2)
}

do {
  try png.write(to: URL(fileURLWithPath: outPath))
} catch {
  fputs("write failed: \(error)\n", stderr)
  exit(3)
}