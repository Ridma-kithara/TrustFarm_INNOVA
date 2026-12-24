import 'package:flutter/material.dart';

/// TrustFarm design language.
///
/// Dark cinematic "field at night" surfaces, living emerald light, warm soil
/// gold, glass panels and display typography. The palette is deliberately
/// low-noise so the 3D scene remains the hero of every screen.
abstract final class TfColors {
  // Mutable semantic palette. AppController switches these before the widget
  // tree rebuilds so every screen follows the app-wide Dark / Light / System
  // setting without duplicating colours per widget.
  static bool isLight = false;

  static Color ink = const Color(0xFF050B0F);
  static Color ink2 = const Color(0xFF07131A);
  static Color ink3 = const Color(0xFF0A1B1B);
  static Color surface = const Color(0xFF0E1D1E);
  static Color surfaceHigh = const Color(0xFF142A28);
  static Color surfaceGlass = const Color(0xCC0D1B1C);
  static Color line = const Color(0x1A9EF4D0);
  static Color lineStrong = const Color(0x339EF4D0);

  static Color mint = const Color(0xFF46E8A1);
  static Color mintDeep = const Color(0xFF19B97A);
  static Color cyan = const Color(0xFF4FD8F4);
  static Color gold = const Color(0xFFF5C451);
  static Color soil = const Color(0xFFB98A5E);

  static Color text = const Color(0xFFEDF8F3);
  static Color textDim = const Color(0xFFA9BDB6);
  static Color textMuted = const Color(0xFF6F8780);

  static Color green = const Color(0xFF41DF93);
  static Color amber = const Color(0xFFF0B429);
  static Color red = const Color(0xFFF2545B);
  static Color grey = const Color(0xFF7A8C87);

  static Gradient background = const RadialGradient(
    center: Alignment(-0.55, -0.9),
    radius: 1.55,
    colors: [Color(0xFF0B2320), Color(0xFF07131A), Color(0xFF050B0F)],
    stops: [0, 0.55, 1],
  );

  static void applyTheme({required bool light}) {
    isLight = light;
    if (light) {
      ink = const Color(0xFFF4F1E8);
      ink2 = const Color(0xFFEEF2E6);
      ink3 = const Color(0xFFE4EDE1);
      surface = const Color(0xFFFFFFFF);
      surfaceHigh = const Color(0xFFF4F8F2);
      surfaceGlass = const Color(0xD9FFFFFF);
      line = const Color(0x21143E2A);
      lineStrong = const Color(0x3D143E2A);
      mint = const Color(0xFF128552);
      mintDeep = const Color(0xFF0A6A3F);
      cyan = const Color(0xFF156EA3);
      gold = const Color(0xFFA86A00);
      soil = const Color(0xFF8A5A36);
      text = const Color(0xFF10271D);
      textDim = const Color(0xFF3D574A);
      textMuted = const Color(0xFF5D7669);
      green = const Color(0xFF0F8F5A);
      amber = const Color(0xFFA86A00);
      red = const Color(0xFFC3334A);
      grey = const Color(0xFF6B7F75);
      background = RadialGradient(
        center: Alignment.center,
        radius: 1.55,
        colors: const [Color(0xFFFDFBF5), Color(0xFFF1F4E9), Color(0xFFEAEEE3)],
        stops: const [0, 0.55, 1],
      );
    } else {
      ink = const Color(0xFF050B0F);
      ink2 = const Color(0xFF07131A);
      ink3 = const Color(0xFF0A1B1B);
      surface = const Color(0xFF0E1D1E);
      surfaceHigh = const Color(0xFF142A28);
      surfaceGlass = const Color(0xCC0D1B1C);
      line = const Color(0x1A9EF4D0);
      lineStrong = const Color(0x339EF4D0);
      mint = const Color(0xFF46E8A1);
      mintDeep = const Color(0xFF19B97A);
      cyan = const Color(0xFF4FD8F4);
      gold = const Color(0xFFF5C451);
      soil = const Color(0xFFB98A5E);
      text = const Color(0xFFEDF8F3);
      textDim = const Color(0xFFA9BDB6);
      textMuted = const Color(0xFF6F8780);
      green = const Color(0xFF41DF93);
      amber = const Color(0xFFF0B429);
      red = const Color(0xFFF2545B);
      grey = const Color(0xFF7A8C87);
      background = RadialGradient(
        center: const Alignment(-0.55, -0.9),
        radius: 1.55,
        colors: const [Color(0xFF0B2320), Color(0xFF071412), Color(0xFF050B0F)],
        stops: const [0, 0.55, 1],
      );
    }
  }
}

abstract final class TfSpace {
  static const xxs = 4.0;
  static const xs = 8.0;
  static const sm = 12.0;
  static const md = 16.0;
  static const lg = 24.0;
  static const xl = 32.0;
  static const xxl = 48.0;
  static const huge = 64.0;
}

abstract final class TfRadius {
  static const sm = 12.0;
  static const md = 18.0;
  static const lg = 24.0;
  static const xl = 32.0;
  static const pill = 999.0;
}

abstract final class TfMotion {
  static const fast = Duration(milliseconds: 160);
  static const base = Duration(milliseconds: 280);
  static const slow = Duration(milliseconds: 520);
  static const cinematic = Duration(milliseconds: 1400);
  static const curve = Curves.easeOutCubic;
  static const spring = Curves.easeOutBack;
}

double motionScale(BuildContext context) {
  final disabled = MediaQuery.maybeOf(context)?.disableAnimations ?? false;
  return disabled ? 0.0 : 1.0;
}

Duration motionDuration(BuildContext context, Duration duration) {
  final scale = motionScale(context);
  if (scale == 0) return Duration.zero;
  return duration;
}

TextStyle _font(
  String family,
  double size,
  FontWeight weight, {
  double? height,
  double? letterSpacing,
  Color? color,
}) {
  return TextStyle(
    fontFamily: family,
    fontSize: size,
    fontWeight: weight,
    height: height,
    letterSpacing: letterSpacing,
    color: color ?? TfColors.text,
    fontVariations: [FontVariation('wght', weight.value.toDouble())],
  );
}

abstract final class TfType {
  static TextStyle display(double size,
          {Color? color, double? height}) =>
      _font('SpaceGrotesk', size, FontWeight.w700,
          height: height ?? 1.02, letterSpacing: -0.8, color: color);

  static TextStyle headline(double size, {Color? color}) =>
      _font('SpaceGrotesk', size, FontWeight.w700,
          height: 1.1, letterSpacing: -0.4, color: color);

  static TextStyle title(double size, {Color? color}) =>
      _font('SpaceGrotesk', size, FontWeight.w600,
          height: 1.2, letterSpacing: -0.2, color: color);

  static TextStyle body(double size,
          {Color? color,
          FontWeight weight = FontWeight.w400}) =>
      _font('Inter', size, weight, height: 1.5, color: color);

  static TextStyle label(
          {Color? color,
          double size = 11,
          FontWeight weight = FontWeight.w600}) =>
      _font('Inter', size, weight,
          height: 1.2, letterSpacing: 1.2, color: color);

  static TextStyle mono(double size,
          {Color? color, FontWeight weight = FontWeight.w600}) =>
      _font('SpaceGrotesk', size, weight,
          height: 1.2, letterSpacing: 0.2, color: color);
}

/// Glow used behind the primary 3D scenes and hero elements.
List<BoxShadow> glowShadow(Color color,
    {double blur = 40, double opacity = 0.35, Offset offset = Offset.zero}) {
  return [
    BoxShadow(
        color: color.withValues(alpha: opacity),
        blurRadius: blur,
        offset: offset),
  ];
}

BoxDecoration glassDecoration({
  double radius = TfRadius.lg,
  Color? color,
  Color? borderColor,
  double borderWidth = 1,
  List<BoxShadow>? shadows,
  Gradient? gradient,
}) {
  return BoxDecoration(
    color: gradient == null ? (color ?? TfColors.surfaceGlass) : null,
    gradient: gradient,
    borderRadius: BorderRadius.circular(radius),
    border: Border.all(color: borderColor ?? TfColors.line, width: borderWidth),
    boxShadow: shadows ??
        const [
          BoxShadow(
              color: Color(0x66000000), blurRadius: 30, offset: Offset(0, 16)),
          BoxShadow(
              color: Color(0x14A7FFD9), blurRadius: 1, offset: Offset(0, -1)),
        ],
  );
}

Color trustColor(String? level) {
  switch (level?.toLowerCase()) {
    case 'green':
      return TfColors.green;
    case 'amber':
      return TfColors.amber;
    case 'red':
      return TfColors.red;
    default:
      return TfColors.grey;
  }
}

extension ColorX on Color {
  /// A translucent variant that works on both old and new Flutter versions.
  Color fade(double alpha) => withValues(alpha: alpha);
}
