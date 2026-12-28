from pathlib import Path

MAC = Path(__file__).resolve().parents[1] / "macOS"
UI = MAC / "Sources" / "TaktMac"


def test_menu_icons_have_logical_point_sizes_even_if_appkit_ignores_swiftui_frames():
    icons = (UI / "TaktIcon.swift").read_text()
    assert "NSSize(width:128,height:128)" not in icons
    assert "NSSize(width:size,height:size)" in icons
    assert "Self.icon(symbol,size:size)" in icons
    assert 'TaktIcon.icon("takt-mark",size:size)' in (UI / "Preferences.swift").read_text()


def test_transparent_aurora_textures_match_premultiplied_metal_blending():
    renderer = (UI / "Aurora.swift").read_text()
    assert "target.sourceRGBBlendFactor = .one\n" in renderer
    assert "target.destinationRGBBlendFactor = .oneMinusSourceAlpha" in renderer
    assert "CGImageAlphaInfo.premultipliedLast" in renderer
    assert ".rgba8Unorm" in renderer
    assert "loader.newTexture(cgImage:" not in renderer
    assert 'texture("aurora-atlas.png")' in renderer
    assert 'texture("aurora-forest.webp")' in renderer
