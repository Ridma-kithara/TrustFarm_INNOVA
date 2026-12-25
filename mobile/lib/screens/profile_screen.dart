import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/app_scope.dart';
import '../core/app_state.dart';
import '../core/design.dart';
import '../core/formatters.dart';
import '../core/models.dart';
import '../widgets/glass.dart';
import '../widgets/layout.dart';
import '../widgets/sheets.dart';

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  Future<int>? _cacheFuture;
  bool _pushLoaded = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final controller = AppScope.read(context);
    _cacheFuture ??= controller.api.cachedResponseCount();
    if (_pushLoaded) return;
    _pushLoaded = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      controller.loadNotificationPrefs();
      controller.loadPushSettings();
    });
  }

  @override
  Widget build(BuildContext context) {
    final controller = AppScope.of(context);
    final user = controller.user;
    final width = MediaQuery.sizeOf(context).width;
    final wide = width >= 980;

    final account = _AccountCard(controller: controller);
    final preferences = _PreferencesCard(controller: controller);
    final push = _PushNotificationCard(controller: controller);
    final data = _DataCard(
      controller: controller,
      cacheFuture: _cacheFuture!,
      onCleared: () =>
          setState(() => _cacheFuture = controller.api.cachedResponseCount()),
    );
    final session = _SessionCard(controller: controller);
    final about = _AboutCard(controller: controller);

    return PagePadding(
      maxWidth: 1240,
      child: SingleChildScrollView(
        padding: EdgeInsets.only(bottom: pageBottomInset(context)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            PageHeader(
              title: 'Profile & settings',
              subtitle:
                  '${user?.role ?? 'farmer'} · ${user?.email ?? 'session'}',
              showTrust: false,
            ),
            const SizedBox(height: 16),
            if (wide)
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    flex: 5,
                    child: Column(
                      children: [
                        account,
                        const SizedBox(height: 14),
                        data,
                        const SizedBox(height: 14),
                        about,
                      ],
                    ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    flex: 6,
                    child: Column(
                      children: [
                        preferences,
                        const SizedBox(height: 14),
                        push,
                        const SizedBox(height: 14),
                        session,
                      ],
                    ),
                  ),
                ],
              )
            else ...[
              account,
              const SizedBox(height: 14),
              preferences,
              const SizedBox(height: 14),
              push,
              const SizedBox(height: 14),
              data,
              const SizedBox(height: 14),
              session,
              const SizedBox(height: 14),
              about,
            ],
          ],
        ),
      ),
    );
  }
}

class _AccountCard extends StatelessWidget {
  const _AccountCard({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final user = controller.user;
    final role = user?.role ?? 'farmer';
    final roleColor = switch (role.toLowerCase()) {
      'admin' => TfColors.gold,
      'officer' => TfColors.cyan,
      _ => TfColors.mint,
    };
    return Container(
      padding: const EdgeInsets.all(22),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: TfColors.isLight
              ? const [Color(0xFFFFFFFF), Color(0xFFF1F6EF)]
              : const [Color(0xFF143229), Color(0xFF0A1717)],
        ),
        borderRadius: BorderRadius.circular(TfRadius.xl),
        border: Border.all(color: TfColors.lineStrong),
        boxShadow: const [
          BoxShadow(
              color: Color(0x99000000), blurRadius: 36, offset: Offset(0, 18))
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 62,
                height: 62,
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: TfColors.isLight
                        ? const [Color(0xFFDDF2E5), Color(0xFFBFE3D0)]
                        : const [Color(0xFF2D5B49), Color(0xFF17342B)],
                  ),
                  shape: BoxShape.circle,
                  border:
                      Border.all(color: TfColors.mint.withValues(alpha: 0.32)),
                  boxShadow: [
                    BoxShadow(
                        color: TfColors.mint.withValues(alpha: 0.15),
                        blurRadius: 24)
                  ],
                ),
                child: Center(
                  child: Text(
                    user?.initials ?? 'TF',
                    style: TfType.display(21, color: TfColors.mint),
                  ),
                ),
              ),
              const SizedBox(width: 15),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      user?.name ?? 'TrustFarm user',
                      style: TfType.headline(23),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 3),
                    Text(
                      user?.email ?? 'No active email',
                      style: TfType.body(11.5, color: TfColors.textMuted),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 18),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              _Tag(
                  label: role.toUpperCase(),
                  color: roleColor,
                  icon: Icons.badge_outlined),
              _Tag(
                label: user?.farmId == null
                    ? 'FARM VIEW'
                    : 'FARM #${user!.farmId}',
                color: TfColors.cyan,
                icon: Icons.landscape_outlined,
              ),
              _Tag(
                  label: 'SECURE SESSION',
                  color: TfColors.mint,
                  icon: Icons.lock_outline_rounded),
            ],
          ),
          const SizedBox(height: 18),
          Container(height: 1, color: TfColors.line),
          const SizedBox(height: 13),
          Row(
            children: [
              Icon(
                controller.offline
                    ? Icons.cloud_off_rounded
                    : Icons.cloud_done_outlined,
                size: 14,
                color: controller.offline ? TfColors.amber : TfColors.green,
              ),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  controller.offline
                      ? 'Offline · last known state from ${timeAgo(controller.cachedAt)}'
                      : 'Connected · live data from the farm server',
                  style: TfType.body(10.5, color: TfColors.textMuted),
                ),
              ),
              Text(
                formatClock(controller.lastUpdated),
                style: TfType.mono(10.5, color: TfColors.textMuted),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _Tag extends StatelessWidget {
  const _Tag({required this.label, required this.color, required this.icon});

  final String label;
  final Color color;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(TfRadius.pill),
        border: Border.all(color: color.withValues(alpha: 0.24)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 11, color: color),
          const SizedBox(width: 5),
          Text(label, style: TfType.label(size: 7.2, color: color)),
        ],
      ),
    );
  }
}

class _PreferencesCard extends StatelessWidget {
  const _PreferencesCard({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    return _SettingsCard(
      kicker: 'EXPERIENCE',
      title: controller.t('Preferences', 'මනාප'),
      subtitle: controller.t(
          'Theme, language, motion, rendering and polling',
          'තේමාව, භාෂාව, චලනය, පෙන්වීම සහ යාවත්කාලීන කිරීම'),
      children: [
        _AppearanceControls(controller: controller),
        _ToggleRow(
          icon: Icons.motion_photos_on_outlined,
          title: 'Auto-rotate the twin',
          body: 'Slow cinematic orbit when the scene is idle.',
          value: controller.autoRotate,
          onChanged: controller.setAutoRotate,
        ),
        _ToggleRow(
          icon: Icons.accessibility_new_rounded,
          title: 'Reduce motion',
          body: 'Pauses camera motion and trims transitions.',
          value: controller.reducedMotion,
          onChanged: controller.setReducedMotion,
        ),
        _ToggleRow(
          icon: Icons.hd_outlined,
          title: 'High-quality 3D',
          body: 'More geometry and particles. Disable on older devices.',
          value: controller.highQuality,
          onChanged: controller.setHighQuality,
        ),
        _ValueRow(
          icon: Icons.sync_rounded,
          title: 'Auto refresh',
          body: 'How often live farm data is pulled.',
          trailing: PopupMenuButton<int>(
            tooltip: 'Choose refresh interval',
            initialValue: controller.refreshSeconds,
            onSelected: controller.setRefreshSeconds,
            color: TfColors.surfaceHigh,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(TfRadius.md),
              side: BorderSide(color: TfColors.lineStrong),
            ),
            itemBuilder: (context) => const [
              PopupMenuItem(value: 10, child: Text('Every 10 seconds')),
              PopupMenuItem(value: 20, child: Text('Every 20 seconds')),
              PopupMenuItem(value: 60, child: Text('Every 60 seconds')),
              PopupMenuItem(value: 0, child: Text('Manual only')),
            ],
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.03),
                borderRadius: BorderRadius.circular(TfRadius.pill),
                border: Border.all(color: TfColors.line),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    controller.refreshSeconds <= 0
                        ? 'Manual'
                        : '${controller.refreshSeconds}s',
                    style: TfType.mono(10.5, color: TfColors.mint),
                  ),
                  const SizedBox(width: 3),
                  Icon(Icons.keyboard_arrow_down_rounded,
                      size: 14, color: TfColors.textMuted),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _AppearanceControls extends StatelessWidget {
  const _AppearanceControls({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final themes = [
      ('dark', Icons.dark_mode_outlined,
          controller.t('Dark', 'අඳුරු')),
      ('light', Icons.light_mode_outlined,
          controller.t('Light', 'ආලෝකය')),
      ('system', Icons.brightness_auto_outlined,
          controller.t('System', 'පද්ධතිය')),
    ];
    final languages = [
      ('en', 'English'),
      ('si', 'සිංහල'),
    ];
    return Padding(
      padding: const EdgeInsets.only(top: 11, bottom: 5),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const _SettingIcon(icon: Icons.palette_outlined),
              const SizedBox(width: 11),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      controller.t('Appearance', 'පෙනුම'),
                      style: TfType.body(12.5,
                          color: TfColors.text, weight: FontWeight.w600),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      controller.t(
                          'Dark, Light or follow the device. Applies across every screen.',
                          'අඳුරු, ආලෝකය හෝ උපාංගය අනුගමනය කරන්න. සියලුම තිරවලට අදාළ වේ.'),
                      style: TfType.body(10, color: TfColors.textMuted)
                          .copyWith(height: 1.45),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 7,
            runSpacing: 7,
            children: [
              for (final theme in themes)
                _ChoicePill(
                  label: theme.$3,
                  icon: theme.$2,
                  selected: controller.themeMode == theme.$1,
                  onTap: () => controller.setThemeMode(theme.$1),
                ),
            ],
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              const _SettingIcon(icon: Icons.translate_rounded),
              const SizedBox(width: 11),
              Expanded(
                child: Text(
                  controller.t('Language', 'භාෂාව'),
                  style: TfType.body(12.5,
                      color: TfColors.text, weight: FontWeight.w600),
                ),
              ),
              for (final lang in languages) ...[
                const SizedBox(width: 6),
                _ChoicePill(
                  label: lang.$2,
                  selected: controller.language == lang.$1,
                  onTap: () => controller.setLanguage(lang.$1),
                ),
              ],
            ],
          ),
          const SizedBox(height: 12),
        ],
      ),
    );
  }
}

class _ChoicePill extends StatelessWidget {
  const _ChoicePill({
    required this.label,
    required this.selected,
    required this.onTap,
    this.icon,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: InkWell(
        borderRadius: BorderRadius.circular(TfRadius.pill),
        onTap: onTap,
        child: AnimatedContainer(
          duration: motionDuration(context, TfMotion.fast),
          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
          decoration: BoxDecoration(
            color: selected
                ? TfColors.mint.withValues(alpha: 0.16)
                : TfColors.surfaceHigh.withValues(alpha: 0.5),
            borderRadius: BorderRadius.circular(TfRadius.pill),
            border: Border.all(
              color: selected
                  ? TfColors.mint.withValues(alpha: 0.55)
                  : TfColors.line,
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[
                Icon(icon,
                    size: 13,
                    color: selected ? TfColors.mint : TfColors.textMuted),
                const SizedBox(width: 5),
              ],
              Text(
                label,
                style: TfType.body(10.5,
                    color: selected ? TfColors.mint : TfColors.textDim,
                    weight: selected ? FontWeight.w700 : FontWeight.w500),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DataCard extends StatelessWidget {
  const _DataCard({
    required this.controller,
    required this.cacheFuture,
    required this.onCleared,
  });

  final AppController controller;
  final Future<int> cacheFuture;
  final VoidCallback onCleared;

  @override
  Widget build(BuildContext context) {
    return _SettingsCard(
      kicker: 'DATA',
      title: 'Offline cache & server',
      subtitle: 'Last-known state is stored on this device',
      children: [
        _ValueRow(
          icon: Icons.dns_outlined,
          title: 'Farm API',
          body: controller.api.baseUrl,
          trailing: IconButton(
            tooltip: 'Copy server URL',
            onPressed: () {
              Clipboard.setData(ClipboardData(text: controller.api.baseUrl));
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(content: Text('Server URL copied')),
              );
            },
            icon: Icon(Icons.copy_rounded,
                size: 15, color: TfColors.textMuted),
          ),
        ),
        _ValueRow(
          icon: Icons.inventory_2_outlined,
          title: 'Cached responses',
          body: 'Readings, zones, trust history and alerts for offline use.',
          trailing: FutureBuilder<int>(
            future: cacheFuture,
            builder: (context, snapshot) => Text(
              snapshot.hasData ? '${snapshot.data}' : '—',
              style: TfType.mono(12, color: TfColors.cyan),
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  'Clearing removes offline access until the next successful refresh. '
                  'It never deletes farm data on the server.',
                  style: TfType.body(10, color: TfColors.textMuted)
                      .copyWith(height: 1.5),
                ),
              ),
              const SizedBox(width: 8),
              TextButton(
                onPressed: () async {
                  final confirmed = await _confirm(
                    context,
                    title: 'Clear offline cache?',
                    message:
                        'You will need a connection to load fresh farm data afterwards.',
                    confirmLabel: 'Clear cache',
                  );
                  if (!confirmed) return;
                  await controller.clearCache();
                  if (!context.mounted) return;
                  onCleared();
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Offline cache cleared')),
                  );
                },
                style: TextButton.styleFrom(
                  foregroundColor: TfColors.amber,
                  minimumSize: const Size(0, 32),
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                child: const Text('Clear', style: TextStyle(fontSize: 11)),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _SessionCard extends StatelessWidget {
  const _SessionCard({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    return _SettingsCard(
      kicker: 'SECURITY',
      title: 'Session',
      subtitle: 'Credentials and sign out',
      children: [
        Row(
          children: [
            Container(
              width: 34,
              height: 34,
              decoration: BoxDecoration(
                color: TfColors.mint.withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: TfColors.mint.withValues(alpha: 0.2)),
              ),
              child:
                  Icon(Icons.key_rounded, size: 15, color: TfColors.mint),
            ),
            const SizedBox(width: 11),
            Expanded(
              child: Text(
                'A bearer token is kept in secure storage on this device and attached to every '
                'Farm API request. Signing out clears the token, identity and cached responses.',
                style: TfType.body(10.5, color: TfColors.textMuted)
                    .copyWith(height: 1.5),
              ),
            ),
          ],
        ),
        const SizedBox(height: 14),
        SizedBox(
          width: double.infinity,
          child: _DangerButton(
            label: 'Sign out of TrustFarm',
            icon: Icons.logout_rounded,
            onPressed: () async {
              final confirmed = await _confirm(
                context,
                title: 'Sign out?',
                message:
                    'Your secure session and offline cache will be removed from this device.',
                confirmLabel: 'Sign out',
              );
              if (!confirmed) return;
              await controller.signOut();
            },
          ),
        ),
      ],
    );
  }
}

class _AboutCard extends StatelessWidget {
  const _AboutCard({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    return _SettingsCard(
      kicker: 'PROJECT',
      title: 'About TrustFarm',
      subtitle: 'ICBT INNOVA 2026 · Silent Force',
      children: [
        Text(
          'Trusted AI irrigation and farm energy for smallholder farms. Trust-gated advice, '
          'a living 3D twin and an offline-first mobile experience.',
          style:
              TfType.body(11, color: TfColors.textMuted).copyWith(height: 1.55),
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            _Tag(
                label: 'SDG 2',
                color: TfColors.green,
                icon: Icons.agriculture_outlined),
            _Tag(
                label: 'SDG 6',
                color: TfColors.cyan,
                icon: Icons.water_drop_outlined),
            _Tag(
                label: 'SDG 13',
                color: TfColors.gold,
                icon: Icons.public_rounded),
          ],
        ),
        const SizedBox(height: 14),
        Row(
          children: [
            Expanded(
              child: Text('Version 1.0.0 · Flutter',
                  style: TfType.body(10, color: TfColors.textMuted)),
            ),
            TextButton(
              onPressed: () => showAboutSheet(context),
              style: TextButton.styleFrom(
                foregroundColor: TfColors.mint,
                minimumSize: const Size(0, 32),
                padding: EdgeInsets.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              child: const Text('Project & limits',
                  style: TextStyle(fontSize: 11)),
            ),
          ],
        ),
      ],
    );
  }
}

class _SettingsCard extends StatelessWidget {
  const _SettingsCard({
    required this.kicker,
    required this.title,
    required this.subtitle,
    required this.children,
  });

  final String kicker;
  final String title;
  final String subtitle;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return GlassPanel(
      padding: const EdgeInsets.fromLTRB(18, 17, 18, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SectionHeading(kicker: kicker, title: title, subtitle: subtitle),
          const SizedBox(height: 12),
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0) Container(height: 1, color: TfColors.line),
            children[i],
          ],
        ],
      ),
    );
  }
}

class _ToggleRow extends StatelessWidget {
  const _ToggleRow({
    required this.icon,
    required this.title,
    required this.body,
    required this.value,
    required this.onChanged,
  });

  final IconData icon;
  final String title;
  final String body;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 11),
      child: Row(
        children: [
          _SettingIcon(icon: icon),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title,
                    style: TfType.body(12.5,
                        color: TfColors.text, weight: FontWeight.w600)),
                const SizedBox(height: 2),
                Text(body,
                    style: TfType.body(10, color: TfColors.textMuted)
                        .copyWith(height: 1.45)),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Switch.adaptive(
            value: value,
            onChanged: onChanged,
            activeThumbColor: TfColors.ink,
            activeTrackColor: TfColors.mint,
            inactiveThumbColor: TfColors.textMuted,
            inactiveTrackColor: Colors.white.withValues(alpha: 0.06),
          ),
        ],
      ),
    );
  }
}

class _ValueRow extends StatelessWidget {
  const _ValueRow({
    required this.icon,
    required this.title,
    required this.body,
    required this.trailing,
  });

  final IconData icon;
  final String title;
  final String body;
  final Widget trailing;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 11),
      child: Row(
        children: [
          _SettingIcon(icon: icon),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title,
                    style: TfType.body(12.5,
                        color: TfColors.text, weight: FontWeight.w600)),
                const SizedBox(height: 2),
                Text(
                  body,
                  style: TfType.body(10, color: TfColors.textMuted)
                      .copyWith(height: 1.45),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          trailing,
        ],
      ),
    );
  }
}

class _SettingIcon extends StatelessWidget {
  const _SettingIcon({required this.icon});

  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 32,
      height: 32,
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.03),
        borderRadius: BorderRadius.circular(9),
        border: Border.all(color: TfColors.line),
      ),
      child: Icon(icon, size: 15, color: TfColors.textDim),
    );
  }
}

class _DangerButton extends StatelessWidget {
  const _DangerButton(
      {required this.label, required this.icon, required this.onPressed});

  final String label;
  final IconData icon;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(TfRadius.pill),
      onTap: onPressed,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
        decoration: BoxDecoration(
          color: TfColors.red.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(TfRadius.pill),
          border: Border.all(color: TfColors.red.withValues(alpha: 0.3)),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 16, color: TfColors.red),
            const SizedBox(width: 8),
            Text(
              label,
              style: TfType.body(12.5,
                  color: TfColors.red, weight: FontWeight.w600),
            ),
          ],
        ),
      ),
    );
  }
}

Future<bool> _confirm(
  BuildContext context, {
  required String title,
  required String message,
  required String confirmLabel,
}) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      backgroundColor: TfColors.isLight ? Colors.white : const Color(0xFF10201E),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(TfRadius.lg),
        side: BorderSide(color: TfColors.lineStrong),
      ),
      title: Text(title, style: TfType.headline(20)),
      content: Text(message,
          style: TfType.body(12.5, color: TfColors.textMuted)
              .copyWith(height: 1.5)),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          style: TextButton.styleFrom(foregroundColor: TfColors.textMuted),
          child: const Text('Cancel'),
        ),
        TextButton(
          onPressed: () => Navigator.of(context).pop(true),
          style: TextButton.styleFrom(foregroundColor: TfColors.red),
          child: Text(confirmLabel),
        ),
      ],
    ),
  );
  return result ?? false;
}


class _PushNotificationCard extends StatefulWidget {
  const _PushNotificationCard({required this.controller});

  final AppController controller;

  @override
  State<_PushNotificationCard> createState() => _PushNotificationCardState();
}

class _PushNotificationCardState extends State<_PushNotificationCard> {
  Future<void> _save(NotificationPrefs next) async {
    final controller = widget.controller;
    final ok = await controller.saveNotificationPrefs(next);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(ok
          ? controller.t('Notification preferences saved',
              'දැනුම්දීම් මනාප සුරකින ලදි')
          : (controller.prefsError ??
              controller.t('Preferences could not be saved',
                  'මනාප සුරැකිය නොහැකි විය'))),
    ));
  }

  Future<void> _editQuietHours(NotificationPrefs current) async {
    final controller = widget.controller;
    var enabled = current.quietEnabled;
    var allowCritical = current.allowCritical;
    final startCtrl = TextEditingController(
        text: current.quietHours['start']?.toString() ?? '22:00');
    final endCtrl = TextEditingController(
        text: current.quietHours['end']?.toString() ?? '06:00');
    final tzCtrl = TextEditingController(
        text: current.quietHours['timezone']?.toString() ?? current.timezone);
    final saved = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text(controller.t('Quiet hours', 'නිශ්ශබ්ද පැය')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(controller.t('Enable quiet hours', 'නිශ්ශබ්ද පැය සක්‍රිය කරන්න')),
                  value: enabled,
                  onChanged: (v) => setDialogState(() => enabled = v),
                ),
                if (enabled) ...[
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: startCtrl,
                          decoration: const InputDecoration(
                              labelText: 'Start (HH:MM)'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: TextField(
                          controller: endCtrl,
                          decoration:
                              const InputDecoration(labelText: 'End (HH:MM)'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: tzCtrl,
                    decoration: InputDecoration(
                        labelText: controller.t('Timezone (IANA)', 'වේලා කලාපය (IANA)')),
                  ),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(controller.t(
                        'Allow critical alerts during quiet hours',
                        'නිශ්ශබ්ද පැය තුළ තීරණාත්මක අනතුරු ඇඟවීම් අනුමත කරන්න')),
                    value: allowCritical,
                    onChanged: (v) => setDialogState(() => allowCritical = v),
                  ),
                ],
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(controller.t('Cancel', 'අවලංගු')),
            ),
            FilledButton(
              onPressed: () async {
                final hhmm = RegExp(r'^([01]\d|2[0-3]):[0-5]\d$');
                if (enabled &&
                    (!hhmm.hasMatch(startCtrl.text.trim()) ||
                        !hhmm.hasMatch(endCtrl.text.trim()))) {
                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                    content: Text(controller.t(
                        'Use 24-hour HH:MM for start and end.',
                        'ආරම්භය සහ අවසානය සඳහා HH:MM භාවිත කරන්න.')),
                  ));
                  return;
                }
                final quiet = enabled
                    ? <String, dynamic>{
                        'enabled': true,
                        'start': startCtrl.text.trim(),
                        'end': endCtrl.text.trim(),
                        'timezone': tzCtrl.text.trim().isEmpty
                            ? 'UTC'
                            : tzCtrl.text.trim(),
                        'allow_critical': allowCritical,
                      }
                    : <String, dynamic>{'enabled': false};
                await _save(current.copyWith(quietHours: quiet));
                if (context.mounted) Navigator.pop(context, true);
              },
              child: Text(controller.t('Save quiet hours', 'සුරකින්න')),
            ),
          ],
        ),
      ),
    );
    startCtrl.dispose();
    endCtrl.dispose();
    tzCtrl.dispose();
    if (saved == true && mounted) setState(() {});
  }

  Future<void> _registerToken() async {
    final controller = widget.controller;
    var platform = 'android';
    final token = TextEditingController();
    final name = TextEditingController(text: 'Mobile device');
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text(controller.t('Register provider token',
              'සැපයුම්කරු ටෝකනය ලියාපදිංචි කරන්න')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  controller.t(
                    'Native FCM/APNs plugins are not bundled in this build. If your build provides a real provider token, register it here; tokens are stored hashed/server-side and never shown again.',
                    'මෙම ගොඩනැගිල්ලේ native FCM/APNs ප්ලගින නොමැත. ඔබේ ගොඩනැගිල්ල සපයන සැබෑ ටෝකනය මෙහි ලියාපදිංචි කරන්න.',
                  ),
                  style: TfType.body(10.5, color: TfColors.textMuted)
                      .copyWith(height: 1.45),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: platform,
                  items: const [
                    DropdownMenuItem(value: 'android', child: Text('Android (FCM)')),
                    DropdownMenuItem(value: 'ios', child: Text('iOS (APNs)')),
                  ],
                  onChanged: (v) {
                    if (v != null) setDialogState(() => platform = v);
                  },
                  decoration: InputDecoration(
                      labelText: controller.t('Platform', 'වේදිකාව')),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: token,
                  autofocus: true,
                  decoration: InputDecoration(
                      labelText: controller.t('Provider device token', 'සැපයුම්කරු උපාංග ටෝකනය')),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: name,
                  decoration: InputDecoration(
                      labelText: controller.t('Device label', 'උපාංග ලේබලය')),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(controller.t('Cancel', 'අවලංගු')),
            ),
            FilledButton(
              onPressed: () async {
                final ok = await controller.registerPushDevice(
                  platform: platform,
                  token: token.text.trim(),
                  deviceName: name.text.trim().isEmpty ? null : name.text.trim(),
                  locale: controller.language,
                );
                if (context.mounted) Navigator.pop(context, ok);
              },
              child: Text(controller.t('Register', 'ලියාපදිංචි කරන්න')),
            ),
          ],
        ),
      ),
    );
    token.dispose();
    name.dispose();
    if (ok != null && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(ok
            ? controller.t('Device registered', 'උපාංගය ලියාපදිංචි විය')
            : (controller.pushError ??
                controller.t('Registration failed', 'ලියාපදිංචිය අසාර්ථක විය'))),
      ));
      if (ok) setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    final prefs = controller.notificationPrefs;
    final config = controller.pushConfig;
    final devices = controller.pushDevices;
    final saving = controller.prefsSaving;
    final categories = prefs?.categories ?? const <String, bool>{};
    return _SettingsCard(
      kicker: 'NOTIFICATIONS & PUSH',
      title: controller.t('Alerts, push & devices', 'ඇඟවීම්, පුෂ් සහ උපාංග'),
      subtitle: controller.t(
          'Server preferences and device registry · tenant scoped',
          'සර්වර් මනාප සහ උපාංග ලේඛනය · ආයතනයට සීමා කළ'),
      children: [
        if (prefs == null)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    controller.prefsError ??
                        controller.t('Loading notification preferences…',
                            'දැනුම්දීම් මනාප පූරණය වෙමින්…'),
                    style: TfType.body(10.5, color: TfColors.textMuted),
                  ),
                ),
                TextButton(
                  onPressed: controller.loadNotificationPrefs,
                  child: Text(controller.t('Retry', 'නැවත උත්සාහ')),
                ),
              ],
            ),
          )
        else ...[
          _ToggleRow(
            icon: Icons.notifications_active_outlined,
            title: controller.t('Push notifications', 'පුෂ් දැනුම්දීම්'),
            body: controller.t(
              'Deliver alerts, task, work-order and chat notifications to registered devices.',
              'ලියාපදිංචි උපාංග වෙත ඇඟවීම් සහ පණිවිඩ යවන්න.',
            ),
            value: prefs.pushEnabled,
            onChanged: saving
                ? (_) {}
                : (v) => _save(prefs.copyWith(pushEnabled: v)),
          ),
          _ToggleRow(
            icon: Icons.email_outlined,
            title: controller.t('Email notifications', 'විද්‍යුත් තැපැල් දැනුම්දීම්'),
            body: controller.t(
              'Preference is stored server-side. Email delivery remains disabled until SMTP is configured.',
              'මනාපය සර්වරයේ සුරැකේ. SMTP සකසන තෙක් ඊමේල් යැවීම අක්‍රියව පවතී.',
            ),
            value: prefs.emailEnabled,
            onChanged: saving ? (_) {} : (v) => _save(prefs.copyWith(emailEnabled: v)),
          ),
          _ToggleRow(
            icon: Icons.sms_outlined,
            title: controller.t('SMS notifications', 'කෙටි පණිවිඩ දැනුම්දීම්'),
            body: controller.t(
              'Preference is stored server-side. SMS delivery remains disabled until a gateway is configured.',
              'මනාපය සර්වරයේ සුරැකේ. SMS ද්වාරයක් සකසන තෙක් SMS යැවීම අක්‍රියව පවතී.',
            ),
            value: prefs.smsEnabled,
            onChanged: saving ? (_) {} : (v) => _save(prefs.copyWith(smsEnabled: v)),
          ),
          Padding(
            padding: const EdgeInsets.only(top: 4, bottom: 4),
            child: Row(
              children: [
                const _SettingIcon(icon: Icons.priority_high_rounded),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        controller.t('Minimum alert severity', 'අවම ඇඟවීම් තීව්‍රතාව'),
                        style: TfType.body(12.5,
                            color: TfColors.text, weight: FontWeight.w600),
                      ),
                      const SizedBox(height: 5),
                      Wrap(
                        spacing: 6,
                        children: [
                          for (final level in const ['info', 'warning', 'critical'])
                            _ChoicePill(
                              label: level,
                              selected: prefs.alertSeverityMin == level,
                              onTap: saving
                                  ? () {}
                                  : () => _save(
                                      prefs.copyWith(alertSeverityMin: level)),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(controller.t('Categories', 'වර්ග'),
                    style: TfType.label(size: 7.5, color: TfColors.textMuted)),
                const SizedBox(height: 5),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final cat in const [
                      'alerts',
                      'tasks',
                      'work_orders',
                      'chat',
                      'system'
                    ])
                      FilterChip(
                        label: Text(cat.replaceAll('_', ' ')),
                        selected: categories[cat] != false,
                        onSelected: saving
                            ? null
                            : (enabled) {
                                final nextCats =
                                    Map<String, bool>.from(categories);
                                nextCats[cat] = enabled;
                                _save(prefs.copyWith(categories: nextCats));
                              },
                      ),
                  ],
                ),
              ],
            ),
          ),
          _ValueRow(
            icon: Icons.do_not_disturb_on_outlined,
            title: controller.t('Quiet hours', 'නිශ්ශබ්ද පැය'),
            body: prefs.quietEnabled
                ? '${prefs.quietHours['start']}–${prefs.quietHours['end']} · ${prefs.quietHours['timezone'] ?? prefs.timezone}${prefs.allowCritical ? ' · critical allowed' : ''}'
                : controller.t('Off', 'අක්‍රිය'),
            trailing: TextButton(
              onPressed: saving ? null : () => _editQuietHours(prefs),
              child: Text(controller.t('Edit', 'සංස්කරණය')),
            ),
          ),
          Text(
            'Timezone: ${prefs.timezone}',
            style: TfType.mono(9.5, color: TfColors.textMuted),
          ),
        ],
        const SizedBox(height: 12),
        Container(height: 1, color: TfColors.line),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: Text(controller.t('Push provider status', 'පුෂ් සැපයුම්කරු තත්ත්වය'),
                  style: TfType.body(12, color: TfColors.text, weight: FontWeight.w700)),
            ),
            IconButton(
              tooltip: controller.t('Refresh push status', 'පුෂ් තත්ත්වය නැවුම් කරන්න'),
              visualDensity: VisualDensity.compact,
              onPressed: () {
                controller.loadPushSettings();
                controller.loadNotificationPrefs();
              },
              icon: Icon(Icons.refresh_rounded,
                  size: 16, color: TfColors.textMuted),
            ),
          ],
        ),
        if (controller.pushError != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Text(controller.pushError!,
                style: TfType.body(10, color: TfColors.amber)),
          ),
        if (config == null)
          Text(
            controller.t('Loading provider configuration…', 'සැපයුම්කරු වින්‍යාසය පූරණය වෙමින්…'),
            style: TfType.body(10.5, color: TfColors.textMuted),
          )
        else ...[
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              _StatusPill(
                label: 'Web Push',
                ok: config.webPushEnabled,
              ),
              _StatusPill(
                label: 'FCM',
                ok: config.configuredFor('android'),
              ),
              _StatusPill(
                label: 'APNs',
                ok: config.configuredFor('ios'),
              ),
              _StatusPill(
                label: 'Worker',
                ok: config.workerRunning,
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            controller.t(
              'Disabled providers record deliveries as not configured; no live push is sent until server-side VAPID, FCM service-account or APNs credentials are set. Native mobile push plugins are not bundled in this Flutter build.',
              'සැකසුම් නොමැති සැපයුම්කරු දැනුම්දීම් not_configured ලෙස සටහන් කරයි; සර්වර් පැත්තේ අක්‍රීය සත්‍ය පුෂ් නොයවයි. මෙම Flutter ගොඩනැගිල්ලේ native mobile push ප්ලගින නොමැත.',
            ),
            style: TfType.body(10, color: TfColors.textMuted)
                .copyWith(height: 1.45),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: Text(
                  '${controller.t('Registered devices', 'ලියාපදිංචි උපාංග')} (${devices.where((d) => !d.revoked).length})',
                  style: TfType.label(size: 8, color: TfColors.textMuted),
                ),
              ),
              TextButton.icon(
                onPressed: _registerToken,
                icon: const Icon(Icons.add_circle_outline, size: 15),
                label: Text(controller.t('Register token', 'ටෝකනය එක් කරන්න')),
              ),
            ],
          ),
          if (devices.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Text(
                controller.t(
                    'No push devices registered for this account yet.',
                    'මෙම ගිණුම සඳහා තවම පුෂ් උපාංග ලියාපදිංචි නැත.'),
                style: TfType.body(10.5, color: TfColors.textMuted),
              ),
            )
          else
            for (final device in devices)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  children: [
                    Icon(
                      device.platform == 'ios'
                          ? Icons.phone_iphone_rounded
                          : device.platform == 'android'
                              ? Icons.android_rounded
                              : Icons.language_rounded,
                      size: 16,
                      color: device.revoked
                          ? TfColors.textMuted
                          : TfColors.mint,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${device.deviceName.isEmpty ? 'Device' : device.deviceName} · ${device.platform}',
                            style: TfType.body(11.5, color: TfColors.text),
                          ),
                          Text(
                            device.revoked
                                ? controller.t('Revoked', 'අවලංගු කළ')
                                : '${controller.t('Active', 'සක්‍රිය')} · ${controller.t('failures', 'අසාර්ථක')} ${device.failureCount} · ${timeAgo(device.lastSeenAt)}',
                            style: TfType.mono(8.5, color: TfColors.textMuted),
                          ),
                        ],
                      ),
                    ),
                    if (!device.revoked)
                      IconButton(
                        tooltip: controller.t('Revoke device', 'උපාංගය ඉවත් කරන්න'),
                        visualDensity: VisualDensity.compact,
                        onPressed: () async {
                          final ok = await controller.revokePushDevice(device.id);
                          if (!context.mounted) return;
                          ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                            content: Text(ok
                                ? controller.t('Device revoked', 'උපාංගය ඉවත් කරන ලදි')
                                : (controller.pushError ?? 'Revoke failed')),
                          ));
                        },
                        icon: Icon(Icons.delete_outline_rounded,
                            size: 17, color: TfColors.red),
                      ),
                  ],
                ),
              ),
        ],
        const SizedBox(height: 8),
        Text(
          controller.t(
            'Only real API state is shown. Nothing is faked when providers or plugins are missing.',
            'සැබෑ API තත්ත්වය පමණක් පෙන්වයි. සැපයුම්කරු හෝ ප්ලගින නොමැති විට කිසිවක් ව්‍යාජ ලෙස නොපෙන්වයි.',
          ),
          style: TfType.body(9.5, color: TfColors.textMuted),
        ),
      ],
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.label, required this.ok});

  final String label;
  final bool ok;

  @override
  Widget build(BuildContext context) {
    final color = ok ? TfColors.mint : TfColors.amber;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(TfRadius.pill),
        border: Border.all(color: color.withValues(alpha: 0.3)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(ok ? Icons.check_circle_outline : Icons.error_outline_rounded,
              size: 12, color: color),
          const SizedBox(width: 4),
          Text('$label: ${ok ? 'configured' : 'not configured'}',
              style: TfType.body(9.5, color: color, weight: FontWeight.w600)),
        ],
      ),
    );
  }
}
