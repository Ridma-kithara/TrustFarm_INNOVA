import 'package:flutter/material.dart';

import '../core/app_scope.dart';
import '../core/app_state.dart';
import '../core/design.dart';
import '../core/formatters.dart';
import '../core/models.dart';
import '../widgets/glass.dart';
import '../widgets/layout.dart';
import '../widgets/states.dart';

/// Field operations workspace: the in-app notification inbox, tenant-scoped
/// tasks with updates, and work orders. Every action is backed by the real
/// REST API and PostgreSQL RLS policies — nothing here is mocked.
class FieldOpsScreen extends StatefulWidget {
  const FieldOpsScreen({super.key});

  @override
  State<FieldOpsScreen> createState() => _FieldOpsScreenState();
}

class _FieldOpsScreenState extends State<FieldOpsScreen> {
  String _tab = 'notifications';
  bool _started = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    final controller = AppScope.read(context);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      controller.refreshNotifications();
      controller.refreshFieldOps();
    });
  }

  @override
  Widget build(BuildContext context) {
    final controller = AppScope.of(context);
    final unread = controller.unreadNotifications;
    return PagePadding(
      maxWidth: 1180,
      child: RefreshIndicator(
        color: TfColors.mint,
        backgroundColor: TfColors.surfaceHigh,
        onRefresh: () async {
          await Future.wait([
            controller.refreshNotifications(),
            controller.refreshFieldOps(),
          ]);
        },
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.only(bottom: pageBottomInset(context)),
          children: [
            PageHeader(
              title: controller.t('Field operations', 'ක්ෂේත්‍ර මෙහෙයුම්'),
              subtitle: controller.t(
                  'Notifications, assigned tasks and work orders', 'දැනුම්දීම්, පැවරුම් සහ වැඩ භාණ්ඩ'),
              showZone: false,
              showTrust: false,
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _TabPill(
                  icon: Icons.notifications_none_rounded,
                  label: unread > 0
                      ? '${controller.t('Inbox', 'එන ලිපි')} ($unread)'
                      : controller.t('Inbox', 'එන ලිපි'),
                  selected: _tab == 'notifications',
                  onTap: () => setState(() => _tab = 'notifications'),
                ),
                _TabPill(
                  icon: Icons.checklist_rounded,
                  label: controller.t(
                      'Tasks (${controller.tasks.length})', 'පැවරුම් (${controller.tasks.length})'),
                  selected: _tab == 'tasks',
                  onTap: () => setState(() => _tab = 'tasks'),
                ),
                _TabPill(
                  icon: Icons.handyman_outlined,
                  label: controller.t('Work orders (${controller.workOrders.length})',
                      'වැඩ භාණ්ඩ (${controller.workOrders.length})'),
                  selected: _tab == 'orders',
                  onTap: () => setState(() => _tab = 'orders'),
                ),
              ],
            ),
            const SizedBox(height: 14),
            if (_tab == 'notifications') _NotificationsPanel(controller: controller),
            if (_tab == 'tasks') _TasksPanel(controller: controller),
            if (_tab == 'orders') _WorkOrdersPanel(controller: controller),
          ],
        ),
      ),
    );
  }
}

class _TabPill extends StatelessWidget {
  const _TabPill({
    required this.icon,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: InkWell(
        borderRadius: BorderRadius.circular(TfRadius.pill),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
          decoration: BoxDecoration(
            color: selected
                ? TfColors.mint.withValues(alpha: 0.16)
                : TfColors.surfaceHigh.withValues(alpha: 0.55),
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
              Icon(icon,
                  size: 15,
                  color: selected ? TfColors.mint : TfColors.textMuted),
              const SizedBox(width: 6),
              Text(
                label,
                style: TfType.body(12,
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

class _PanelShell extends StatelessWidget {
  const _PanelShell({
    required this.controller,
    required this.loading,
    required this.error,
    required this.onRetry,
    required this.empty,
    required this.children,
    this.action,
    this.offline = false,
  });

  final AppController controller;
  final bool loading;
  final String? error;
  final VoidCallback onRetry;
  final Widget empty;
  final List<Widget> children;
  final Widget? action;
  final bool offline;

  @override
  Widget build(BuildContext context) {
    return GlassPanel(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (action != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Align(alignment: Alignment.centerRight, child: action),
            ),
          if (offline)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: InlineNotice(
                message: controller.t(
                    'Offline — showing cached field data.', 'නොබැඳි — සුරකින ලද දත්ත පෙන්වයි.'),
                color: TfColors.amber,
                icon: Icons.cloud_off_rounded,
              ),
            ),
          if (error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: InlineNotice(
                message: error!,
                color: TfColors.amber,
                icon: Icons.error_outline_rounded,
                action: TextButton(onPressed: onRetry, child: const Text('Retry')),
              ),
            ),
          if (loading && children.isEmpty)
            const Padding(
              padding: EdgeInsets.all(28),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (children.isEmpty)
            empty
          else
            ...children,
        ],
      ),
    );
  }
}

class _NotificationsPanel extends StatelessWidget {
  const _NotificationsPanel({required this.controller});

  final AppController controller;

  @override
  Widget build(BuildContext context) {
    final items = controller.notifications;
    return _PanelShell(
      controller: controller,
      loading: controller.notificationsLoading,
      error: controller.notificationsError,
      offline: controller.notificationsOffline,
      onRetry: controller.refreshNotifications,
      action: controller.unreadNotifications > 0
          ? TfButton(
              label: controller.t('Mark all read', 'සියල්ල කියවූ ලෙස'),
              secondary: true,
              icon: Icons.done_all_rounded,
              onPressed: () => controller.markAllNotificationsRead(),
            )
          : null,
      empty: EmptyState(
        icon: Icons.notifications_off_outlined,
        title: controller.t('Inbox is clear', 'එන ලිපි හිස්'),
        message: controller.t(
          'Task assignments, mentions, alert summaries and system notices appear here.',
          'පැවරුම්, සඳහන්, අනතුරු ඇඟවීම් සහ පද්ධති දැනුම්දීම් මෙහි පෙන්වයි.',
        ),
      ),
      children: [
        for (final n in items)
          _NotificationTile(controller: controller, item: n),
      ],
    );
  }
}

class _NotificationTile extends StatelessWidget {
  const _NotificationTile({required this.controller, required this.item});

  final AppController controller;
  final NotificationItem item;

  @override
  Widget build(BuildContext context) {
    final color = switch (item.severity) {
      'critical' => TfColors.red,
      'warning' => TfColors.amber,
      _ => TfColors.cyan,
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        borderRadius: BorderRadius.circular(TfRadius.md),
        onTap: item.read ? null : () => controller.markNotificationRead(item.id),
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: item.read
                ? TfColors.surfaceHigh.withValues(alpha: 0.35)
                : color.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(TfRadius.md),
            border: Border.all(
              color: item.read ? TfColors.line : color.withValues(alpha: 0.35),
            ),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 8,
                height: 8,
                margin: const EdgeInsets.only(top: 5),
                decoration: BoxDecoration(
                  color: item.read ? TfColors.grey : color,
                  shape: BoxShape.circle,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      item.title,
                      style: TfType.body(13,
                          color: TfColors.text,
                          weight: item.read ? FontWeight.w500 : FontWeight.w700),
                    ),
                    if (item.body != null && item.body!.trim().isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Text(item.body!,
                          maxLines: 3,
                          overflow: TextOverflow.ellipsis,
                          style: TfType.body(11.5, color: TfColors.textDim)
                              .copyWith(height: 1.4)),
                    ],
                    const SizedBox(height: 5),
                    Text(
                      '${item.type} · ${timeAgo(item.createdAt)}',
                      style: TfType.mono(9, color: TfColors.textMuted),
                    ),
                  ],
                ),
              ),
              if (!item.read)
                IconButton(
                  tooltip: controller.t('Mark read', 'කියවූ ලෙස'),
                  visualDensity: VisualDensity.compact,
                  onPressed: () => controller.markNotificationRead(item.id),
                  icon: Icon(Icons.mark_email_read_outlined,
                      size: 17, color: TfColors.mint),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TasksPanel extends StatelessWidget {
  const _TasksPanel({required this.controller});

  final AppController controller;

  Future<void> _newTask(BuildContext context) async {
    final farms = <int, String>{};
    for (final zone in controller.zones) {
      if (zone.farmId > 0) farms[zone.farmId] = zone.farm;
    }
    if (farms.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(controller.t(
            'No accessible farm is loaded yet.', 'ප්‍රවේශ විය හැකි ගොවිපලක් තවම නැත.')),
      ));
      return;
    }
    final title = TextEditingController();
    final description = TextEditingController();
    var farmId = farms.keys.first;
    var priority = 'normal';
    final created = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setStateDialog) => AlertDialog(
          title: Text(controller.t('New task', 'නව පැවරුම')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: title,
                  autofocus: true,
                  decoration: InputDecoration(
                      labelText: controller.t('Title', 'ශීර්ෂය')),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: description,
                  maxLines: 3,
                  decoration: InputDecoration(
                      labelText: controller.t('Details (optional)', 'විස්තර (අත්‍යවශ්‍ය නොවේ)')),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<int>(
                  initialValue: farmId,
                  items: [
                    for (final e in farms.entries)
                      DropdownMenuItem(value: e.key, child: Text(e.value)),
                  ],
                  onChanged: (v) {
                    if (v != null) setStateDialog(() => farmId = v);
                  },
                  decoration:
                      InputDecoration(labelText: controller.t('Farm', 'ගොවිපල')),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: priority,
                  items: const [
                    DropdownMenuItem(value: 'low', child: Text('Low')),
                    DropdownMenuItem(value: 'normal', child: Text('Normal')),
                    DropdownMenuItem(value: 'high', child: Text('High')),
                    DropdownMenuItem(value: 'urgent', child: Text('Urgent')),
                  ],
                  onChanged: (v) {
                    if (v != null) setStateDialog(() => priority = v);
                  },
                  decoration:
                      InputDecoration(labelText: controller.t('Priority', 'ප්‍රමුඛතාව')),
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
                final ok = await controller.createTask(
                  farmId: farmId,
                  title: title.text,
                  description: description.text,
                  priority: priority,
                );
                if (context.mounted) Navigator.pop(context, ok != null);
              },
              child: Text(controller.t('Create task', 'පැවරුම සාදන්න')),
            ),
          ],
        ),
      ),
    );
    if (created != true || !context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(controller.t('Task created', 'පැවරුම සාදන ලදි')),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final items = controller.tasks;
    return _PanelShell(
      controller: controller,
      loading: controller.fieldLoading,
      error: controller.fieldError,
      offline: controller.fieldOffline,
      onRetry: controller.refreshFieldOps,
      action: TfButton(
        label: controller.t('New task', 'නව පැවරුම'),
        icon: Icons.add_task_rounded,
        secondary: true,
        busy: controller.fieldSaving,
        onPressed: controller.fieldSaving ? null : () => _newTask(context),
      ),
      empty: EmptyState(
        icon: Icons.task_alt_rounded,
        title: controller.t('No tasks yet', 'පැවරුම් නැත'),
        message: controller.t(
          'Create a field task or wait for a manager to assign one. Task assignments trigger push/in-app notifications.',
          'ක්ෂේත්‍ර පැවරුමක් සාදන්න හෝ කළමනාකරුවෙකු පැවරුම් කිරීම බලාපොරොත්තු වන්න.',
        ),
      ),
      children: [
        for (final task in items)
          _TaskCard(controller: controller, task: task),
      ],
    );
  }
}

class _TaskCard extends StatelessWidget {
  const _TaskCard({required this.controller, required this.task});

  final AppController controller;
  final TrustTask task;

  Future<void> _addNote(BuildContext context) async {
    final note = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(controller.t('Add task update', 'පැවරුම් සටහනක්')),
        content: TextField(
          controller: note,
          maxLines: 3,
          autofocus: true,
          decoration: InputDecoration(
              labelText: controller.t('Progress note', 'ප්‍රගති සටහන')),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text(controller.t('Cancel', 'අවලංගු')),
          ),
          FilledButton(
            onPressed: () async {
              final ok = await controller.addTaskUpdate(task.id, note.text);
              if (context.mounted) {
                Navigator.pop(context);
                if (ok) {
                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                    content: Text(controller.t('Task update saved', 'සටහන සුරකින ලදි')),
                  ));
                }
              }
            },
            child: Text(controller.t('Save update', 'සුරකින්න')),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final statusColor = switch (task.status) {
      'done' => TfColors.mint,
      'in_progress' => TfColors.cyan,
      'cancelled' => TfColors.grey,
      _ => task.overdue ? TfColors.red : TfColors.amber,
    };
    final nextStatus = task.status == 'done' || task.status == 'cancelled'
        ? null
        : task.status == 'open'
            ? 'in_progress'
            : 'done';
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: TfColors.surfaceHigh.withValues(alpha: 0.42),
          borderRadius: BorderRadius.circular(TfRadius.md),
          border: Border.all(color: TfColors.line),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Text(task.title,
                      style: TfType.body(13.5,
                          color: TfColors.text, weight: FontWeight.w700)),
                ),
                const SizedBox(width: 8),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: statusColor.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(TfRadius.pill),
                    border: Border.all(color: statusColor.withValues(alpha: 0.4)),
                  ),
                  child: Text(task.status.replaceAll('_', ' ').toUpperCase(),
                      style: TfType.mono(8, color: statusColor)),
                ),
              ],
            ),
            if (task.description != null && task.description!.trim().isNotEmpty) ...[
              const SizedBox(height: 5),
              Text(task.description!,
                  style: TfType.body(11.5, color: TfColors.textDim)
                      .copyWith(height: 1.4)),
            ],
            const SizedBox(height: 7),
            Wrap(
              spacing: 10,
              runSpacing: 4,
              children: [
                _Meta(icon: Icons.landscape_outlined, label: task.farmName.isEmpty ? 'Farm #${task.farmId}' : task.farmName),
                if (task.zoneName != null)
                  _Meta(icon: Icons.pin_drop_outlined, label: task.zoneName!),
                _Meta(icon: Icons.flag_outlined, label: task.priority),
                if (task.assigneeName != null)
                  _Meta(icon: Icons.person_outline, label: task.assigneeName!),
                if (task.dueAt != null)
                  _Meta(icon: Icons.schedule_rounded, label: formatDateTime(task.dueAt)),
              ],
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                if (nextStatus != null)
                  OutlinedButton.icon(
                    onPressed: controller.fieldSaving
                        ? null
                        : () async {
                            final ok =
                                await controller.updateTaskStatus(task.id, nextStatus);
                            if (!ok && context.mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                                content: Text(controller.fieldError ??
                                    'Task could not be updated.'),
                              ));
                            }
                          },
                    icon: Icon(
                        nextStatus == 'done'
                            ? Icons.check_circle_outline
                            : Icons.play_arrow_rounded,
                        size: 16),
                    label: Text(nextStatus == 'done'
                        ? controller.t('Complete', 'සම්පූර්ණ කරන්න')
                        : controller.t('Start', 'ආරම්භ කරන්න')),
                  ),
                TextButton.icon(
                  onPressed: () => _addNote(context),
                  icon: const Icon(Icons.note_add_outlined, size: 16),
                  label: Text(controller.t('Add update', 'සටහනක්')),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _WorkOrdersPanel extends StatelessWidget {
  const _WorkOrdersPanel({required this.controller});

  final AppController controller;

  Future<void> _newWorkOrder(BuildContext context) async {
    final farms = <int, String>{};
    for (final zone in controller.zones) {
      if (zone.farmId > 0) farms[zone.farmId] = zone.farm;
    }
    if (farms.isEmpty) return;
    final notes = TextEditingController();
    var farmId = farms.keys.first;
    var type = 'inspect';
    final created = await showDialog<bool>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setStateDialog) => AlertDialog(
          title: Text(controller.t('New work order', 'නව වැඩ භාණ්ඩය')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                DropdownButtonFormField<int>(
                  initialValue: farmId,
                  items: [
                    for (final e in farms.entries)
                      DropdownMenuItem(value: e.key, child: Text(e.value)),
                  ],
                  onChanged: (v) {
                    if (v != null) setStateDialog(() => farmId = v);
                  },
                  decoration:
                      InputDecoration(labelText: controller.t('Farm', 'ගොවිපල')),
                ),
                const SizedBox(height: 10),
                DropdownButtonFormField<String>(
                  initialValue: type,
                  items: const [
                    DropdownMenuItem(value: 'inspect', child: Text('Inspect')),
                    DropdownMenuItem(value: 'install', child: Text('Install')),
                    DropdownMenuItem(value: 'repair', child: Text('Repair')),
                    DropdownMenuItem(value: 'replace', child: Text('Replace')),
                  ],
                  onChanged: (v) {
                    if (v != null) setStateDialog(() => type = v);
                  },
                  decoration:
                      InputDecoration(labelText: controller.t('Type', 'වර්ගය')),
                ),
                const SizedBox(height: 10),
                TextField(
                  controller: notes,
                  maxLines: 3,
                  decoration: InputDecoration(
                      labelText: controller.t('Notes (optional)', 'සටහන් (අත්‍යවශ්‍ය නොවේ)')),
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
                final ok = await controller.createWorkOrder(
                    farmId: farmId, type: type, notes: notes.text);
                if (context.mounted) Navigator.pop(context, ok != null);
              },
              child: Text(controller.t('Create', 'සාදන්න')),
            ),
          ],
        ),
      ),
    );
    if (created != true || !context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(controller.t('Work order created', 'වැඩ භාණ්ඩය සාදන ලදි')),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final items = controller.workOrders;
    return _PanelShell(
      controller: controller,
      loading: controller.fieldLoading,
      error: controller.fieldError,
      offline: controller.fieldOffline,
      onRetry: controller.refreshFieldOps,
      action: TfButton(
        label: controller.t('Request work order', 'වැඩ භාණ්ඩයක් ඉල්ලන්න'),
        icon: Icons.handyman_outlined,
        secondary: true,
        busy: controller.fieldSaving,
        onPressed: controller.fieldSaving ? null : () => _newWorkOrder(context),
      ),
      empty: EmptyState(
        icon: Icons.handyman_outlined,
        title: controller.t('No work orders', 'වැඩ භාණ්ඩ නැත'),
        message: controller.t(
          'Installation, inspection, repair and replacement requests for your farms appear here.',
          'ඔබේ ගොවිපල සඳහා ස්ථාපන, පරීක්ෂා, අලුත්වැඩියා සහ ප්‍රතිස්ථාපන ඉල්ලීම් මෙහි පෙන්වයි.',
        ),
      ),
      children: [
        for (final order in items) _WorkOrderCard(controller: controller, order: order),
      ],
    );
  }
}

class _WorkOrderCard extends StatelessWidget {
  const _WorkOrderCard({required this.controller, required this.order});

  final AppController controller;
  final WorkOrder order;

  @override
  Widget build(BuildContext context) {
    final color = switch (order.status) {
      'completed' => TfColors.mint,
      'cancelled' => TfColors.grey,
      'in_progress' => TfColors.cyan,
      'scheduled' => TfColors.amber,
      _ => TfColors.amber,
    };
    final canAdvance = controller.user?.role.startsWith('platform') == true ||
        controller.user?.role == 'technician';
    final next = switch (order.status) {
      'open' => 'scheduled',
      'scheduled' => 'in_progress',
      'in_progress' => 'completed',
      _ => null,
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: TfColors.surfaceHigh.withValues(alpha: 0.42),
          borderRadius: BorderRadius.circular(TfRadius.md),
          border: Border.all(color: TfColors.line),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text('${order.type.toUpperCase()} · #${order.id}',
                      style: TfType.body(13,
                          color: TfColors.text, weight: FontWeight.w700)),
                ),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: color.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(TfRadius.pill),
                    border: Border.all(color: color.withValues(alpha: 0.4)),
                  ),
                  child: Text(order.status.replaceAll('_', ' ').toUpperCase(),
                      style: TfType.mono(8, color: color)),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Wrap(
              spacing: 10,
              runSpacing: 4,
              children: [
                _Meta(
                    icon: Icons.landscape_outlined,
                    label: order.farmName.isEmpty
                        ? 'Farm #${order.farmId}'
                        : order.farmName),
                if (order.assigneeName != null)
                  _Meta(icon: Icons.person_outline, label: order.assigneeName!),
                if (order.scheduledFor != null)
                  _Meta(
                      icon: Icons.schedule_rounded,
                      label: formatDateTime(order.scheduledFor)),
              ],
            ),
            if (order.notes != null && order.notes!.trim().isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(order.notes!,
                  style: TfType.body(11.5, color: TfColors.textDim)),
            ],
            if (canAdvance && next != null) ...[
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: controller.fieldSaving
                    ? null
                    : () => controller.updateWorkOrderStatus(order.id, next),
                icon: const Icon(Icons.arrow_forward_rounded, size: 16),
                label: Text(controller.t('Mark $next', 'ලකුණු කරන්න $next')),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _Meta extends StatelessWidget {
  const _Meta({required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 12, color: TfColors.textMuted),
        const SizedBox(width: 4),
        Text(label, style: TfType.body(10.5, color: TfColors.textMuted)),
      ],
    );
  }
}
