import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'models.dart';

enum SessionPhase { booting, signedOut, signedIn }

/// Single source of truth for the app. It keeps the existing REST contract
/// (zones / status / readings / trust-history / alerts) and adds the settings
/// that make the experience feel personal without changing server behaviour.
class AppController extends ChangeNotifier {
  AppController({required this.api});

  final TrustFarmApi api;

  static const _kAutoRotate = 'tf:autoRotate';
  static const _kReducedMotion = 'tf:reducedMotion';
  static const _kRefreshSeconds = 'tf:refreshSeconds';
  static const _kRangeHours = 'tf:rangeHours';
  static const _kHighQuality = 'tf:highQuality';
  static const _kLastSeenAlert = 'tf:lastSeenAlert';
  static const _kThemeMode = 'tf:themeMode';
  static const _kLanguage = 'tf:language';

  SessionPhase phase = SessionPhase.booting;
  UserProfile? user;

  List<ZoneInfo> zones = const [];
  int? selectedZoneId;
  ZoneStatus status = const ZoneStatus();
  List<Reading> readings = const [];
  List<TrustPoint> trustHistory = const [];
  List<AlertInfo> alerts = const [];

  int rangeHours = 24;
  bool loading = false;
  bool refreshing = false;
  bool offline = false;
  bool serverReachable = true;
  String? error;
  DateTime? cachedAt;
  DateTime? lastUpdated;

  bool autoRotate = true;
  bool reducedMotion = false;
  bool highQuality = true;
  int refreshSeconds = 20;

  int? lastSeenAlertId;
  AlertInfo? pendingAlert;

  // Appearance & language (app-wide, persisted on device).
  String themeMode = 'dark';
  String language = 'en';
  bool get isLight => themeMode == 'light';

  /// Lightweight English / Sinhala helper for the mobile surfaces that are
  /// translated so far. Tamil is registered as a future locale only.
  String t(String en, String si) => language == 'si' ? si : en;

  // Team chat
  List<ChatConversation> conversations = const [];
  Map<int, List<ChatMessage>> chatMessages = const {};
  bool chatLoading = false;
  bool chatLoaded = false;
  bool chatOffline = false;
  String? chatError;
  DateTime? chatUpdatedAt;

  // AGRO assistant
  List<AssistantThread> assistantThreads = const [];
  Map<int, List<AssistantMessage>> assistantMessages = const {};
  bool assistantLoading = false;
  bool assistantLoaded = false;
  bool assistantOffline = false;
  bool assistantSending = false;
  String? assistantError;

  // Notifications, push and field operations
  List<NotificationItem> notifications = const [];
  int unreadNotifications = 0;
  bool notificationsLoading = false;
  bool notificationsOffline = false;
  String? notificationsError;

  NotificationPrefs? notificationPrefs;
  bool prefsLoading = false;
  String? prefsError;
  bool prefsSaving = false;

  PushConfigInfo? pushConfig;
  List<PushDeviceInfo> pushDevices = const [];
  String? pushError;

  List<TrustTask> tasks = const [];
  List<WorkOrder> workOrders = const [];
  bool fieldLoading = false;
  bool fieldOffline = false;
  String? fieldError;
  bool fieldSaving = false;

  List<ChatContact> chatContacts = const [];
  IceConfig? iceConfig;
  Map<int, List<CallSession>> callsByConversation = const {};

  Timer? _poller;
  AppLifecycleListener? _lifecycle;
  bool _started = false;
  Future<void>? _inFlight;

  ZoneInfo? get selectedZone {
    for (final zone in zones) {
      if (zone.id == selectedZoneId) return zone;
    }
    return zones.isEmpty ? null : zones.first;
  }

  bool get hasData => status.reading != null || status.trust.hasData;
  bool get isReady => phase == SessionPhase.signedIn;

  Future<void> boot() async {
    if (_started) return;
    _started = true;
    await _loadSettings();

    try {
      final restored = await api.restoreSession();
      if (restored != null) {
        user = restored;
        phase = SessionPhase.signedIn;
        _startLifecycle();
        notifyListeners();
        await refresh(showSpinner: true);
      } else {
        phase = SessionPhase.signedOut;
        notifyListeners();
      }
    } catch (_) {
      phase = SessionPhase.signedOut;
      notifyListeners();
    }
  }

  Future<String?> signIn(String email, String password,
      {String? mfaCode}) async {
    if (email.trim().isEmpty) return 'Enter your email address.';
    if (!RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(email.trim())) {
      return 'Enter a valid email address.';
    }
    if (password.isEmpty) return 'Enter your password.';

    loading = true;
    error = null;
    notifyListeners();
    try {
      user = await api.login(email, password, mfaCode: mfaCode);
      phase = SessionPhase.signedIn;
      loading = false;
      lastSeenAlertId = null;
      _startLifecycle();
      notifyListeners();
      await refresh(showSpinner: true);
      return null;
    } on ApiFailure catch (failure) {
      loading = false;
      notifyListeners();
      return failure.message;
    } catch (_) {
      loading = false;
      notifyListeners();
      return 'Something went wrong while signing in. Please try again.';
    }
  }

  void setThemeMode(String mode) {
    if (!const ['dark', 'light', 'system'].contains(mode)) return;
    themeMode = mode;
    _saveString(_kThemeMode, mode);
    notifyListeners();
  }

  void setLanguage(String code) {
    if (!const ['en', 'si'].contains(code)) return;
    language = code;
    _saveString(_kLanguage, code);
    notifyListeners();
  }

  Future<void> refreshChat() async {
    if (phase != SessionPhase.signedIn) return;
    chatLoading = !chatLoaded;
    chatError = null;
    notifyListeners();
    try {
      final result = await api.conversations();
      conversations = result.data;
      chatOffline = result.offline;
      chatLoaded = true;
      chatUpdatedAt = DateTime.now();
    } on UnauthorizedFailure {
      await signOut();
      return;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
    } catch (_) {
      chatError = 'Unable to load conversations. Please try again.';
    } finally {
      chatLoading = false;
      notifyListeners();
    }
  }

  Future<List<ChatMessage>> loadChatMessages(int conversationId) async {
    final rows = await api.messages(conversationId);
    chatMessages = {...chatMessages, conversationId: rows};
    notifyListeners();
    return rows;
  }

  Future<ChatMessage?> sendChatMessage(int conversationId, String body,
      {int? replyToId}) async {
    final text = body.trim();
    if (text.isEmpty) return null;
    chatError = null;
    try {
      final message = await api.sendMessage(
        conversationId,
        text,
        clientMessageId:
            'm-${DateTime.now().microsecondsSinceEpoch}-${text.hashCode.abs()}',
        replyToId: replyToId,
      );
      final existing = chatMessages[conversationId] ?? const <ChatMessage>[];
      if (!existing.any((m) => m.id == message.id)) {
        chatMessages = {
          ...chatMessages,
          conversationId: [...existing, message],
        };
      }
      try {
        await api.markConversationRead(conversationId,
            lastMessageId: message.id);
      } catch (_) {
        // Read receipt is best-effort; the message itself is already saved.
      }
      notifyListeners();
      await refreshChat();
      if (conversationId == selectedConversationId) {
        await loadChatMessages(conversationId);
      }
      return message;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return null;
    } catch (_) {
      chatError = 'Message could not be sent. Please try again.';
      notifyListeners();
      return null;
    }
  }

  int? selectedConversationId;
  void selectConversation(int? id) {
    if (selectedConversationId == id) return;
    selectedConversationId = id;
    notifyListeners();
  }

  int? selectedAssistantThreadId;
  void selectAssistantThread(int? id) {
    if (selectedAssistantThreadId == id) return;
    selectedAssistantThreadId = id;
    notifyListeners();
  }

  Future<bool> acknowledgeAlert(AlertInfo alert) async {
    error = null;
    try {
      await api.acknowledgeAlert(alert.id);
      alerts = [
        for (final item in alerts)
          if (item.id == alert.id)
            AlertInfo(
              id: item.id,
              zoneId: item.zoneId,
              ts: item.ts,
              severity: item.severity,
              message: item.message,
              acknowledged: true,
            )
          else
            item,
      ];
      if (pendingAlert?.id == alert.id) pendingAlert = null;
      notifyListeners();
      return true;
    } on ApiFailure catch (failure) {
      error = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      error = 'Alert could not be acknowledged. Please try again.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> resolveAlert(AlertInfo alert, {String? note}) async {
    error = null;
    try {
      await api.resolveAlert(alert.id, resolutionNote: note);
      alerts = [
        for (final item in alerts)
          if (item.id != alert.id) item,
      ];
      if (pendingAlert?.id == alert.id) pendingAlert = null;
      notifyListeners();
      await refresh();
      return true;
    } on ApiFailure catch (failure) {
      error = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      error = 'Alert could not be resolved. Please try again.';
      notifyListeners();
      return false;
    }
  }

  Future<void> refreshAssistant() async {
    if (phase != SessionPhase.signedIn) return;
    assistantLoading = !assistantLoaded;
    assistantError = null;
    notifyListeners();
    try {
      final result = await api.assistantThreads();
      assistantThreads = result.data;
      assistantOffline = result.offline;
      assistantLoaded = true;
    } on UnauthorizedFailure {
      await signOut();
      return;
    } on ApiFailure catch (failure) {
      assistantError = failure.message;
    } catch (_) {
      assistantError = 'Unable to reach AGRO. Please try again.';
    } finally {
      assistantLoading = false;
      notifyListeners();
    }
  }

  Future<List<AssistantMessage>> loadAssistantMessages(int threadId) async {
    final rows = await api.assistantMessages(threadId);
    assistantMessages = {...assistantMessages, threadId: rows};
    notifyListeners();
    return rows;
  }

  Future<AssistantThread?> startAssistantThread({String? title}) async {
    assistantError = null;
    try {
      final thread = await api.createAssistantThread(
        title: title,
        zoneIds: selectedZoneId == null ? const [] : [selectedZoneId!],
      );
      assistantThreads = [thread, ...assistantThreads];
      assistantMessages = {...assistantMessages, thread.id: const []};
      notifyListeners();
      return thread;
    } on ApiFailure catch (failure) {
      assistantError = failure.message;
      notifyListeners();
      return null;
    } catch (_) {
      assistantError = 'AGRO conversation could not be started.';
      notifyListeners();
      return null;
    }
  }

  Future<AssistantMessage?> sendAgroMessage(int threadId, String content) async {
    final text = content.trim();
    if (text.isEmpty || assistantSending) return null;
    assistantSending = true;
    assistantError = null;
    notifyListeners();
    try {
      final reply = await api.sendAssistantMessage(threadId, text);
      final existing = assistantMessages[threadId] ?? const <AssistantMessage>[];
      assistantMessages = {
        ...assistantMessages,
        threadId: [...existing, reply],
      };
      return reply;
    } on ApiFailure catch (failure) {
      assistantError = failure.message;
      return null;
    } catch (_) {
      assistantError = 'AGRO could not answer right now. Please try again.';
      return null;
    } finally {
      assistantSending = false;
      notifyListeners();
    }
  }

  // ------------------------------------------------- notifications & push

  Future<void> refreshNotifications() async {
    if (phase != SessionPhase.signedIn) return;
    notificationsLoading = true;
    notificationsError = null;
    notifyListeners();
    try {
      final result = await api.notifications();
      notifications = result.data.items;
      unreadNotifications = result.data.unread;
      notificationsOffline = result.offline;
    } on UnauthorizedFailure {
      await signOut();
      return;
    } on ApiFailure catch (failure) {
      notificationsError = failure.message;
    } catch (_) {
      notificationsError = 'Unable to load notifications. Please try again.';
    } finally {
      notificationsLoading = false;
      notifyListeners();
    }
  }

  Future<bool> markNotificationRead(int id) async {
    notificationsError = null;
    try {
      await api.markNotificationRead(id);
      notifications = [
        for (final n in notifications)
          if (n.id == id)
            NotificationItem(
              id: n.id,
              type: n.type,
              severity: n.severity,
              title: n.title,
              body: n.body,
              resourceType: n.resourceType,
              resourceId: n.resourceId,
              readAt: DateTime.now(),
              createdAt: n.createdAt,
            )
          else
            n,
      ];
      unreadNotifications =
          notifications.where((n) => !n.read).length;
      notifyListeners();
      return true;
    } on ApiFailure catch (failure) {
      notificationsError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      notificationsError = 'Could not mark notification as read.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> markAllNotificationsRead() async {
    notificationsError = null;
    try {
      await api.markAllNotificationsRead();
      final now = DateTime.now();
      notifications = [
        for (final n in notifications)
          if (n.read)
            n
          else
            NotificationItem(
              id: n.id,
              type: n.type,
              severity: n.severity,
              title: n.title,
              body: n.body,
              resourceType: n.resourceType,
              resourceId: n.resourceId,
              readAt: now,
              createdAt: n.createdAt,
            ),
      ];
      unreadNotifications = 0;
      notifyListeners();
      return true;
    } on ApiFailure catch (failure) {
      notificationsError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      notificationsError = 'Could not mark notifications as read.';
      notifyListeners();
      return false;
    }
  }

  Future<void> loadNotificationPrefs() async {
    if (phase != SessionPhase.signedIn) return;
    prefsLoading = true;
    prefsError = null;
    notifyListeners();
    try {
      notificationPrefs = await api.notificationPrefs();
    } on ApiFailure catch (failure) {
      prefsError = failure.message;
    } catch (_) {
      prefsError = 'Unable to load notification preferences.';
    } finally {
      prefsLoading = false;
      notifyListeners();
    }
  }

  Future<bool> saveNotificationPrefs(NotificationPrefs prefs) async {
    prefsSaving = true;
    prefsError = null;
    notifyListeners();
    try {
      notificationPrefs = await api.updateNotificationPrefs(prefs);
      return true;
    } on ApiFailure catch (failure) {
      prefsError = failure.message;
      return false;
    } catch (_) {
      prefsError = 'Unable to save notification preferences.';
      return false;
    } finally {
      prefsSaving = false;
      notifyListeners();
    }
  }

  Future<void> loadPushSettings() async {
    if (phase != SessionPhase.signedIn) return;
    pushError = null;
    try {
      final results = await Future.wait<Object>([
        api.pushConfig(),
        api.pushDevices(),
      ]);
      pushConfig = results[0] as PushConfigInfo;
      pushDevices = results[1] as List<PushDeviceInfo>;
    } on ApiFailure catch (failure) {
      pushError = failure.message;
    } catch (_) {
      pushError = 'Unable to load push device settings.';
    } finally {
      notifyListeners();
    }
  }

  Future<bool> registerPushDevice({
    required String platform,
    required String token,
    String? deviceName,
    String? locale,
    String? timezone,
  }) async {
    pushError = null;
    try {
      await api.registerPushDevice(
        platform: platform,
        token: token,
        deviceName: deviceName,
        locale: locale,
        timezone: timezone,
      );
      await loadPushSettings();
      return true;
    } on ApiFailure catch (failure) {
      pushError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      pushError = 'Device token could not be registered.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> revokePushDevice(int id) async {
    pushError = null;
    try {
      await api.revokePushDevice(id);
      await loadPushSettings();
      return true;
    } on ApiFailure catch (failure) {
      pushError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      pushError = 'Could not revoke push device.';
      notifyListeners();
      return false;
    }
  }

  // ----------------------------------------------------------- field ops

  Future<void> refreshFieldOps() async {
    if (phase != SessionPhase.signedIn) return;
    fieldLoading = true;
    fieldError = null;
    notifyListeners();
    try {
      final results = await Future.wait<Object>([
        api.tasks(),
        api.workOrders(),
      ]);
      final taskRes = results[0] as Fetched<List<TrustTask>>;
      final orderRes = results[1] as Fetched<List<WorkOrder>>;
      tasks = taskRes.data;
      workOrders = orderRes.data;
      fieldOffline = taskRes.offline || orderRes.offline;
    } on UnauthorizedFailure {
      await signOut();
      return;
    } on ApiFailure catch (failure) {
      fieldError = failure.message;
    } catch (_) {
      fieldError = 'Unable to load field operations. Please try again.';
    } finally {
      fieldLoading = false;
      notifyListeners();
    }
  }

  Future<TrustTask?> createTask({
    required int farmId,
    required String title,
    int? zoneId,
    String? description,
    String priority = 'normal',
  }) async {
    if (title.trim().length < 2) return null;
    fieldSaving = true;
    fieldError = null;
    notifyListeners();
    try {
      final created = await api.createTask(
        farmId: farmId,
        title: title,
        zoneId: zoneId,
        description: description,
        priority: priority,
      );
      tasks = [created, ...tasks];
      return created;
    } on ApiFailure catch (failure) {
      fieldError = failure.message;
      return null;
    } catch (_) {
      fieldError = 'Task could not be created.';
      return null;
    } finally {
      fieldSaving = false;
      notifyListeners();
    }
  }

  Future<bool> updateTaskStatus(int taskId, String status) async {
    fieldSaving = true;
    fieldError = null;
    notifyListeners();
    try {
      final updated = await api.updateTask(taskId, status: status);
      tasks = [
        for (final t in tasks)
          if (t.id == taskId) updated else t,
      ];
      return true;
    } on ApiFailure catch (failure) {
      fieldError = failure.message;
      return false;
    } catch (_) {
      fieldError = 'Task could not be updated.';
      return false;
    } finally {
      fieldSaving = false;
      notifyListeners();
    }
  }

  Future<bool> addTaskUpdate(int taskId, String body) async {
    if (body.trim().isEmpty) return false;
    fieldError = null;
    try {
      await api.addTaskUpdate(taskId, body.trim());
      return true;
    } on ApiFailure catch (failure) {
      fieldError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      fieldError = 'Task update could not be saved.';
      notifyListeners();
      return false;
    }
  }

  Future<WorkOrder?> createWorkOrder({
    required int farmId,
    String type = 'inspect',
    String? notes,
  }) async {
    fieldSaving = true;
    fieldError = null;
    notifyListeners();
    try {
      final created = await api.createWorkOrder(
          farmId: farmId, type: type, notes: notes);
      workOrders = [created, ...workOrders];
      return created;
    } on ApiFailure catch (failure) {
      fieldError = failure.message;
      return null;
    } catch (_) {
      fieldError = 'Work order could not be created.';
      return null;
    } finally {
      fieldSaving = false;
      notifyListeners();
    }
  }

  Future<bool> updateWorkOrderStatus(int id, String status) async {
    fieldSaving = true;
    fieldError = null;
    notifyListeners();
    try {
      final updated = await api.updateWorkOrder(id, status: status);
      workOrders = [
        for (final w in workOrders)
          if (w.id == id) updated else w,
      ];
      return true;
    } on ApiFailure catch (failure) {
      fieldError = failure.message;
      return false;
    } catch (_) {
      fieldError = 'Work order could not be updated.';
      return false;
    } finally {
      fieldSaving = false;
      notifyListeners();
    }
  }

  // --------------------------------------------------------------- chat extras

  Future<void> loadContacts() async {
    try {
      chatContacts = (await api.chatContacts()).data;
      notifyListeners();
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
    }
  }

  Future<ChatConversation?> createConversation({
    String type = 'group',
    String? name,
    String? description,
    List<int> participantUserIds = const [],
  }) async {
    chatError = null;
    try {
      final created = await api.createConversation(
        type: type,
        name: name,
        description: description,
        farmId: selectedZone?.farmId,
        participantUserIds: participantUserIds,
      );
      conversations = [created, ...conversations];
      selectedConversationId = created.id;
      chatMessages = {...chatMessages, created.id: const []};
      notifyListeners();
      return created;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return null;
    } catch (_) {
      chatError = 'Conversation could not be created.';
      notifyListeners();
      return null;
    }
  }

  Future<ChatConversation?> updateConversation(int id,
      {String? name, String? description}) async {
    chatError = null;
    try {
      final updated = await api.updateConversation(id,
          name: name, description: description);
      conversations = [
        for (final c in conversations)
          if (c.id == id) updated else c,
      ];
      notifyListeners();
      return updated;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return null;
    } catch (_) {
      chatError = 'Conversation could not be updated.';
      notifyListeners();
      return null;
    }
  }

  Future<bool> addParticipant(int conversationId, int userId) async {
    chatError = null;
    try {
      final updated = await api.addParticipant(conversationId, userId);
      conversations = [
        for (final c in conversations)
          if (c.id == conversationId) updated else c,
      ];
      notifyListeners();
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      chatError = 'Participant could not be added.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> removeParticipant(int conversationId, int userId) async {
    chatError = null;
    try {
      await api.removeParticipant(conversationId, userId);
      if (userId == user?.id) {
        conversations =
            conversations.where((c) => c.id != conversationId).toList();
        if (selectedConversationId == conversationId) {
          selectedConversationId = null;
        }
      } else {
        final existing = conversations
            .where((c) => c.id == conversationId)
            .firstOrNull;
        if (existing != null) {
          final updated = ChatConversation(
            id: existing.id,
            type: existing.type,
            title: existing.title,
            description: existing.description,
            participants: existing.participants
                .where((p) => p.userId != userId)
                .toList(),
            lastMessage: existing.lastMessage,
            lastMessageAt: existing.lastMessageAt,
            unreadCount: existing.unreadCount,
            pinned: existing.pinned,
            muted: existing.muted,
            archived: existing.archived,
            canManage: existing.canManage,
            isOwner: existing.isOwner,
          );
          conversations = [
            for (final c in conversations)
              if (c.id == conversationId) updated else c,
          ];
        }
      }
      notifyListeners();
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      chatError = 'Participant could not be removed.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> updateConversationState(int conversationId,
      {bool? muted, bool? pinned, bool? archived}) async {
    chatError = null;
    try {
      final updated = await api.updateConversationState(conversationId,
          muted: muted, pinned: pinned, archived: archived);
      if (archived == true) {
        conversations =
            conversations.where((c) => c.id != conversationId).toList();
        if (selectedConversationId == conversationId) {
          selectedConversationId = null;
        }
      } else {
        conversations = [
          for (final c in conversations)
            if (c.id == conversationId) updated else c,
        ];
      }
      notifyListeners();
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      chatError = 'Conversation state could not be updated.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> editMessage(
      int conversationId, int messageId, String body) async {
    chatError = null;
    try {
      await api.editMessage(conversationId, messageId, body.trim());
      await loadChatMessages(conversationId);
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      chatError = 'Message could not be edited.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> deleteMessage(int conversationId, int messageId) async {
    chatError = null;
    try {
      await api.deleteMessage(conversationId, messageId);
      await loadChatMessages(conversationId);
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      chatError = 'Message could not be deleted.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> toggleReaction(
      int conversationId, int messageId, String emoji) async {
    chatError = null;
    try {
      await api.toggleReaction(conversationId, messageId, emoji);
      await loadChatMessages(conversationId);
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    } catch (_) {
      chatError = 'Reaction could not be updated.';
      notifyListeners();
      return false;
    }
  }

  Future<bool> toggleStar(int conversationId, int messageId) async {
    try {
      await api.toggleStar(conversationId, messageId);
      await loadChatMessages(conversationId);
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    }
  }

  Future<bool> togglePin(int conversationId, int messageId) async {
    try {
      await api.togglePin(conversationId, messageId);
      await loadChatMessages(conversationId);
      return true;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return false;
    }
  }

  // ---------------------------------------------------------------- calls

  Future<IceConfig?> loadIceConfig() async {
    try {
      iceConfig = await api.iceConfig();
      notifyListeners();
      return iceConfig;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return null;
    }
  }

  Future<void> loadCalls(int conversationId) async {
    try {
      final rows = await api.conversationCalls(conversationId);
      callsByConversation = {...callsByConversation, conversationId: rows};
      notifyListeners();
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
    }
  }

  Future<CallSession?> startCall(int conversationId, {String kind = 'audio'}) async {
    chatError = null;
    try {
      final call = await api.startCall(conversationId, kind: kind);
      await loadCalls(conversationId);
      return call;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return null;
    }
  }

  Future<CallSession?> callAction(
      int conversationId, int callId, String action) async {
    chatError = null;
    try {
      final CallSession call = switch (action) {
        'accept' => await api.acceptCall(callId),
        'decline' => await api.declineCall(callId),
        _ => await api.endCall(callId),
      };
      await loadCalls(conversationId);
      return call;
    } on ApiFailure catch (failure) {
      chatError = failure.message;
      notifyListeners();
      return null;
    }
  }

  Future<void> signOut() async {
    _poller?.cancel();
    _poller = null;
    _lifecycle?.dispose();
    _lifecycle = null;
    await api.logout();
    user = null;
    phase = SessionPhase.signedOut;
    zones = const [];
    selectedZoneId = null;
    status = const ZoneStatus();
    readings = const [];
    trustHistory = const [];
    alerts = const [];
    error = null;
    offline = false;
    cachedAt = null;
    lastUpdated = null;
    pendingAlert = null;
    conversations = const [];
    chatMessages = const {};
    chatLoaded = false;
    chatError = null;
    assistantThreads = const [];
    assistantMessages = const {};
    assistantLoaded = false;
    assistantError = null;
    selectedConversationId = null;
    selectedAssistantThreadId = null;
    notifications = const [];
    unreadNotifications = 0;
    notificationsError = null;
    notificationPrefs = null;
    prefsError = null;
    pushConfig = null;
    pushDevices = const [];
    pushError = null;
    tasks = const [];
    workOrders = const [];
    fieldError = null;
    chatContacts = const [];
    iceConfig = null;
    callsByConversation = const {};
    _started = false;
    notifyListeners();
  }

  Future<void> refresh({bool showSpinner = false}) {
    final running = _inFlight;
    if (running != null) return running;
    final future = _refresh(showSpinner: showSpinner);
    _inFlight = future.whenComplete(() => _inFlight = null);
    return _inFlight!;
  }

  Future<void> _refresh({required bool showSpinner}) async {
    if (phase != SessionPhase.signedIn) return;
    if (showSpinner || !hasData) {
      loading = true;
    } else {
      refreshing = true;
    }
    error = null;
    notifyListeners();

    try {
      final zoneResult = await api.zones();
      zones = zoneResult.data;
      if (zones.isNotEmpty) {
        final validSelection = zones.any((zone) => zone.id == selectedZoneId);
        selectedZoneId = validSelection ? selectedZoneId : zones.first.id;
      } else {
        selectedZoneId = null;
      }

      var anyOffline = zoneResult.offline;
      DateTime? newestCache = zoneResult.cachedAt;

      if (selectedZoneId != null) {
        final id = selectedZoneId!;
        final results = await Future.wait<Object>([
          api.zoneStatus(id),
          api.readings(id, hours: rangeHours),
          api.trustHistory(id, hours: rangeHours),
          api.alerts(),
        ]);

        final statusResult = results[0] as Fetched<ZoneStatus>;
        final readingResult = results[1] as Fetched<List<Reading>>;
        final trustResult = results[2] as Fetched<List<TrustPoint>>;
        final alertResult = results[3] as Fetched<List<AlertInfo>>;

        status = statusResult.data;
        readings = readingResult.data;
        trustHistory = trustResult.data;
        alerts = _sortedAlerts(alertResult.data);

        anyOffline = anyOffline ||
            statusResult.offline ||
            readingResult.offline ||
            trustResult.offline ||
            alertResult.offline;
        newestCache = statusResult.cachedAt ?? newestCache;

        _handleNewCriticalAlert();
      }

      offline = anyOffline;
      cachedAt = newestCache;
      lastUpdated = DateTime.now();
      serverReachable = !anyOffline;
      error = null;
    } on UnauthorizedFailure {
      await signOut();
      return;
    } on ApiFailure catch (failure) {
      error = failure.message;
      serverReachable = false;
      offline = cachedAt != null;
    } catch (_) {
      error = 'Unable to refresh farm data. Please try again.';
      serverReachable = false;
    } finally {
      loading = false;
      refreshing = false;
      notifyListeners();
    }
  }

  Future<void> selectZone(int id) async {
    if (id == selectedZoneId) return;
    selectedZoneId = id;
    status = const ZoneStatus();
    readings = const [];
    trustHistory = const [];
    notifyListeners();
    await refresh(showSpinner: true);
  }

  Future<void> setRange(int hours) async {
    if (hours == rangeHours) return;
    rangeHours = hours;
    await _saveInt(_kRangeHours, hours);
    notifyListeners();
    await refresh();
  }

  void setAutoRotate(bool value) {
    autoRotate = value;
    _saveBool(_kAutoRotate, value);
    notifyListeners();
  }

  void setReducedMotion(bool value) {
    reducedMotion = value;
    _saveBool(_kReducedMotion, value);
    notifyListeners();
  }

  void setHighQuality(bool value) {
    highQuality = value;
    _saveBool(_kHighQuality, value);
    notifyListeners();
  }

  void setRefreshSeconds(int seconds) {
    refreshSeconds = seconds;
    _saveInt(_kRefreshSeconds, seconds);
    _schedulePolling();
    notifyListeners();
  }

  Future<void> clearCache() async {
    await api.clearCache();
    notifyListeners();
  }

  void dismissPendingAlert() {
    final alert = pendingAlert;
    if (alert != null) {
      lastSeenAlertId = alert.id;
      _saveInt(_kLastSeenAlert, alert.id);
    }
    pendingAlert = null;
    notifyListeners();
  }

  List<AlertInfo> _sortedAlerts(List<AlertInfo> input) {
    final copy = [...input];
    copy.sort((a, b) {
      final aTime = a.ts?.millisecondsSinceEpoch ?? 0;
      final bTime = b.ts?.millisecondsSinceEpoch ?? 0;
      final byTime = bTime.compareTo(aTime);
      return byTime != 0 ? byTime : b.id.compareTo(a.id);
    });
    return copy;
  }

  void _handleNewCriticalAlert() {
    if (alerts.isEmpty) return;
    final highestId =
        alerts.fold<int>(0, (max, alert) => alert.id > max ? alert.id : max);
    if (lastSeenAlertId == null) {
      lastSeenAlertId = highestId;
      _saveInt(_kLastSeenAlert, highestId);
      return;
    }
    final newestCritical = alerts
        .where((alert) => alert.id > lastSeenAlertId! && _isCritical(alert))
        .firstOrNull;
    if (newestCritical != null) {
      pendingAlert = newestCritical;
    }
  }

  bool _isCritical(AlertInfo alert) =>
      alert.severity == 'critical' || alert.severity == 'high';

  void _startLifecycle() {
    _lifecycle?.dispose();
    _lifecycle = AppLifecycleListener(
      onResume: () {
        if (phase == SessionPhase.signedIn) {
          refresh();
          _schedulePolling();
        }
      },
      onPause: () {
        _poller?.cancel();
        _poller = null;
      },
    );
    _schedulePolling();
  }

  void _schedulePolling() {
    _poller?.cancel();
    _poller = null;
    if (phase != SessionPhase.signedIn || refreshSeconds <= 0) return;
    _poller = Timer.periodic(Duration(seconds: refreshSeconds), (_) {
      refresh();
    });
  }

  Future<void> _loadSettings() async {
    final prefs = await SharedPreferences.getInstance();
    autoRotate = prefs.getBool(_kAutoRotate) ?? true;
    reducedMotion = prefs.getBool(_kReducedMotion) ?? false;
    highQuality = prefs.getBool(_kHighQuality) ?? true;
    refreshSeconds = prefs.getInt(_kRefreshSeconds) ?? 20;
    rangeHours = prefs.getInt(_kRangeHours) ?? 24;
    lastSeenAlertId = prefs.getInt(_kLastSeenAlert);
    final storedTheme = prefs.getString(_kThemeMode);
    themeMode = const ['dark', 'light', 'system'].contains(storedTheme)
        ? storedTheme!
        : 'dark';
    final storedLanguage = prefs.getString(_kLanguage);
    language = storedLanguage == 'si' ? 'si' : 'en';
  }

  Future<void> _saveBool(String key, bool value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(key, value);
  }

  Future<void> _saveInt(String key, int value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(key, value);
  }

  Future<void> _saveString(String key, String value) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(key, value);
  }

  @override
  void dispose() {
    _poller?.cancel();
    _lifecycle?.dispose();
    api.dispose();
    super.dispose();
  }
}
