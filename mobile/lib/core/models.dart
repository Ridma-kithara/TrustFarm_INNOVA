/// Plain data models that mirror the FastAPI responses exactly.
/// Parsing is defensive: a field the backend has not produced yet must never
/// crash the UI.
library;

double? asDouble(dynamic value) {
  if (value is num) return value.toDouble();
  if (value is String) return double.tryParse(value);
  return null;
}

int? asInt(dynamic value) {
  if (value is int) return value;
  if (value is num) return value.toInt();
  if (value is String) return int.tryParse(value);
  return null;
}

DateTime? asDate(dynamic value) {
  if (value is String && value.isNotEmpty) {
    return DateTime.tryParse(value)?.toLocal();
  }
  if (value is num) {
    return DateTime.fromMillisecondsSinceEpoch((value * 1000).round(),
            isUtc: true)
        .toLocal();
  }
  return null;
}

String asText(dynamic value, {String fallback = ''}) =>
    value is String ? value : fallback;

class UserProfile {
  const UserProfile({
    required this.id,
    required this.email,
    required this.name,
    required this.role,
    this.farmId,
  });

  final int id;
  final String email;
  final String name;
  final String role;
  final int? farmId;

  String get initials {
    final source = name.trim().isNotEmpty ? name : email;
    final parts =
        source.split(RegExp(r'[\s.@_]+')).where((p) => p.isNotEmpty).toList();
    if (parts.isEmpty) return 'TF';
    if (parts.length == 1) {
      return parts.first
          .substring(0, parts.first.length.clamp(0, 2))
          .toUpperCase();
    }
    return (parts.first[0] + parts[1][0]).toUpperCase();
  }

  factory UserProfile.fromJson(Map<String, dynamic> json) => UserProfile(
        id: asInt(json['id']) ?? 0,
        email: asText(json['email']),
        name: asText(json['name'], fallback: asText(json['email'])),
        role: asText(json['membership_role'],
            fallback: asText(json['role'], fallback: 'farmer')),
        farmId: asInt(json['farm_id']),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'email': email,
        'name': name,
        'role': role,
        'farm_id': farmId,
      };
}

class ZoneInfo {
  const ZoneInfo({
    required this.id,
    required this.name,
    required this.farmId,
    required this.farm,
    required this.crop,
  });

  final int id;
  final String name;
  final int farmId;
  final String farm;
  final String crop;

  String get displayName => farm.isEmpty ? name : '$farm · $name';

  factory ZoneInfo.fromJson(Map<String, dynamic> json) => ZoneInfo(
        id: asInt(json['id']) ?? 0,
        name: asText(json['name'], fallback: 'Zone'),
        farmId: asInt(json['farm_id']) ?? 0,
        farm: asText(json['farm']),
        crop: asText(json['crop']),
      );
}

class Reading {
  const Reading({
    this.ts,
    this.soil1,
    this.soil2,
    this.temp,
    this.hum,
    this.rain,
    this.flow,
    this.battV,
    this.battSoc,
    this.genW,
    this.loadW,
  });

  final DateTime? ts;
  final double? soil1;
  final double? soil2;
  final double? temp;
  final double? hum;
  final double? rain;
  final double? flow;
  final double? battV;
  final double? battSoc;
  final double? genW;
  final double? loadW;

  double? get soilAverage {
    if (soil1 == null && soil2 == null) return null;
    if (soil1 == null) return soil2;
    if (soil2 == null) return soil1;
    return (soil1! + soil2!) / 2;
  }

  factory Reading.fromJson(Map<String, dynamic> json) => Reading(
        ts: asDate(json['ts']),
        soil1: asDouble(json['soil1']),
        soil2: asDouble(json['soil2']),
        temp: asDouble(json['temp']),
        hum: asDouble(json['hum']),
        rain: asDouble(json['rain']),
        flow: asDouble(json['flow']),
        battV: asDouble(json['batt_v']),
        battSoc: asDouble(json['batt_soc']),
        genW: asDouble(json['gen_w']),
        loadW: asDouble(json['load_w']),
      );
}

class TrustFlag {
  const TrustFlag({required this.code, required this.message});

  final String code;
  final String message;

  factory TrustFlag.fromJson(dynamic json) {
    if (json is String) return TrustFlag(code: 'FLAG', message: json);
    if (json is Map) {
      return TrustFlag(
        code: asText(json['code'], fallback: 'FLAG'),
        message: asText(json['message'], fallback: 'Sensor check required'),
      );
    }
    return const TrustFlag(code: 'FLAG', message: 'Sensor check required');
  }
}

class TrustInfo {
  const TrustInfo({
    this.ts,
    this.level = 'Unknown',
    this.score,
    this.flags = const [],
  });

  final DateTime? ts;
  final String level;
  final double? score;
  final List<TrustFlag> flags;

  bool get hasData => level.toLowerCase() != 'unknown';

  factory TrustInfo.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const TrustInfo();
    final rawFlags = json['flags'];
    return TrustInfo(
      ts: asDate(json['ts']),
      level: asText(json['level'], fallback: 'Unknown'),
      score: asDouble(json['score']),
      flags: rawFlags is List
          ? rawFlags.map(TrustFlag.fromJson).toList()
          : const [],
    );
  }
}

class Recommendation {
  const Recommendation({
    this.ts,
    this.need,
    this.forecastSoil,
    this.irrigate = false,
    this.advice = 'Waiting for data…',
    this.reason = '',
  });

  final DateTime? ts;
  final String? need;
  final double? forecastSoil;
  final bool irrigate;
  final String advice;
  final String reason;

  factory Recommendation.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const Recommendation();
    return Recommendation(
      ts: asDate(json['ts']),
      need: json['need'] is String ? json['need'] as String : null,
      forecastSoil: asDouble(json['forecast_soil']),
      irrigate: json['irrigate'] == true,
      advice: asText(json['advice'], fallback: 'Waiting for data…'),
      reason: asText(json['reason']),
    );
  }
}

class EnergyInfo {
  const EnergyInfo({
    this.mode = 'UNKNOWN',
    this.irrigationOk = false,
    this.surplusW = 0,
    this.message = 'Energy data unavailable',
  });

  final String mode;
  final bool irrigationOk;
  final double surplusW;
  final String message;

  factory EnergyInfo.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const EnergyInfo();
    return EnergyInfo(
      mode: asText(json['mode'], fallback: 'UNKNOWN'),
      irrigationOk: json['irrigation_ok'] == true,
      surplusW: asDouble(json['surplus_w']) ?? 0,
      message: asText(json['message'], fallback: 'Energy data unavailable'),
    );
  }
}

class ZoneStatus {
  const ZoneStatus({
    this.reading,
    this.trust = const TrustInfo(),
    this.recommendation = const Recommendation(),
    this.energy = const EnergyInfo(),
  });

  final Reading? reading;
  final TrustInfo trust;
  final Recommendation recommendation;
  final EnergyInfo energy;

  factory ZoneStatus.fromJson(Map<String, dynamic> json) {
    final reading = json['reading'];
    return ZoneStatus(
      reading:
          reading is Map<String, dynamic> ? Reading.fromJson(reading) : null,
      trust: TrustInfo.fromJson(json['trust'] is Map<String, dynamic>
          ? json['trust'] as Map<String, dynamic>
          : null),
      recommendation: Recommendation.fromJson(
        json['recommendation'] is Map<String, dynamic>
            ? json['recommendation'] as Map<String, dynamic>
            : null,
      ),
      energy: EnergyInfo.fromJson(json['energy'] is Map<String, dynamic>
          ? json['energy'] as Map<String, dynamic>
          : null),
    );
  }
}

class TrustPoint {
  const TrustPoint({this.ts, this.level = 'Unknown', this.score = 0});

  final DateTime? ts;
  final String level;
  final double score;

  factory TrustPoint.fromJson(Map<String, dynamic> json) => TrustPoint(
        ts: asDate(json['ts']),
        level: asText(json['level'], fallback: 'Unknown'),
        score: asDouble(json['score']) ?? 0,
      );
}

class AlertInfo {
  const AlertInfo({
    required this.id,
    required this.severity,
    required this.message,
    this.zoneId,
    this.ts,
    this.acknowledged = false,
  });

  final int id;
  final int? zoneId;
  final DateTime? ts;
  final String severity;
  final String message;
  final bool acknowledged;

  factory AlertInfo.fromJson(Map<String, dynamic> json) => AlertInfo(
        id: asInt(json['id']) ?? 0,
        zoneId: asInt(json['zone_id']),
        ts: asDate(json['ts']),
        severity: asText(json['severity'], fallback: 'info').toLowerCase(),
        message: asText(json['message'], fallback: 'System alert'),
        acknowledged: json['acknowledged'] == true,
      );
}

class Fetched<T> {
  const Fetched({required this.data, this.offline = false, this.cachedAt});

  final T data;
  final bool offline;
  final DateTime? cachedAt;
}

extension FirstOrNullX<T> on Iterable<T> {
  T? get firstOrNull => isEmpty ? null : first;
}

// ---------------------------------------------------------------- Team chat

class ChatParticipant {
  const ChatParticipant({
    required this.userId,
    required this.name,
    this.role = 'member',
  });

  final int userId;
  final String name;
  final String role;

  factory ChatParticipant.fromJson(Map<String, dynamic> json) =>
      ChatParticipant(
        userId: asInt(json['user_id']) ?? 0,
        name: asText(json['name'], fallback: 'Member'),
        role: asText(json['role'], fallback: 'member'),
      );
}

class ChatConversation {
  const ChatConversation({
    required this.id,
    required this.type,
    required this.title,
    this.description = '',
    this.participants = const [],
    this.lastMessage,
    this.lastMessageAt,
    this.unreadCount = 0,
    this.pinned = false,
    this.muted = false,
    this.archived = false,
    this.canManage = false,
    this.isOwner = false,
  });

  final int id;
  final String type;
  final String title;
  final String description;
  final List<ChatParticipant> participants;
  final String? lastMessage;
  final DateTime? lastMessageAt;
  final int unreadCount;
  final bool pinned;
  final bool muted;
  final bool archived;
  final bool canManage;
  final bool isOwner;

  bool get isGroup => type != 'direct';

  factory ChatConversation.fromJson(Map<String, dynamic> json) {
    final rawParts = json['participants'];
    final last = json['last_message'];
    return ChatConversation(
      id: asInt(json['id']) ?? 0,
      type: asText(json['type'], fallback: 'direct'),
      title: asText(json['title'],
          fallback: asText(json['name'], fallback: 'Conversation')),
      description: asText(json['description']),
      participants: rawParts is List
          ? rawParts
              .whereType<Map<String, dynamic>>()
              .map(ChatParticipant.fromJson)
              .toList()
          : const [],
      lastMessage: last is Map<String, dynamic>
          ? asText(last['body'], fallback: '')
          : null,
      lastMessageAt: last is Map<String, dynamic> ? asDate(last['created_at']) : null,
      unreadCount: asInt(json['unread_count']) ?? asInt(json['unread']) ?? 0,
      pinned: json['pinned'] == true,
      muted: json['muted'] == true,
      archived: json['archived'] == true,
      canManage: json['can_manage'] == true,
      isOwner: json['is_owner'] == true,
    );
  }
}

class ChatReaction {
  const ChatReaction({required this.emoji, required this.count, this.mine = false});

  final String emoji;
  final int count;
  final bool mine;

  factory ChatReaction.fromJson(Map<String, dynamic> json) => ChatReaction(
        emoji: asText(json['emoji'], fallback: '?'),
        count: asInt(json['count']) ?? 1,
        mine: json['mine'] == true,
      );
}

class ChatAttachment {
  const ChatAttachment({
    required this.id,
    required this.filename,
    this.mime = '',
    this.sizeBytes = 0,
    this.kind = 'file',
    this.durationMs,
    this.scanStatus = 'pending',
    this.scanEngine,
  });

  final int id;
  final String filename;
  final String mime;
  final int sizeBytes;
  final String kind;
  final int? durationMs;
  final String scanStatus;
  final String? scanEngine;

  bool get isImage => kind == 'image' || mime.startsWith('image/');
  bool get isVoice => kind == 'voice' || mime.startsWith('audio/');
  bool get isClean => scanStatus == 'clean';

  factory ChatAttachment.fromJson(Map<String, dynamic> json) => ChatAttachment(
        id: asInt(json['id']) ?? 0,
        filename: asText(json['filename'], fallback: 'Attachment'),
        mime: asText(json['mime']),
        sizeBytes: asInt(json['size_bytes']) ?? 0,
        kind: asText(json['kind'], fallback: 'file'),
        durationMs: asInt(json['duration_ms']),
        scanStatus: asText(json['scan_status'], fallback: 'pending'),
        scanEngine: json['scan_engine'] is String ? json['scan_engine'] as String : null,
      );
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.conversationId,
    required this.senderName,
    required this.body,
    this.senderUserId,
    this.kind = 'text',
    this.createdAt,
    this.editedAt,
    this.replyToId,
    this.replyPreview,
    this.deleted = false,
    this.starred = false,
    this.pinned = false,
    this.reactions = const [],
    this.attachments = const [],
  });

  final int id;
  final int conversationId;
  final int? senderUserId;
  final String senderName;
  final String body;
  final String kind;
  final DateTime? createdAt;
  final DateTime? editedAt;
  final int? replyToId;
  final String? replyPreview;
  final bool deleted;
  final bool starred;
  final bool pinned;
  final List<ChatReaction> reactions;
  final List<ChatAttachment> attachments;

  List<String> get attachmentNames =>
      attachments.map((a) => a.filename).toList(growable: false);

  bool get edited => editedAt != null;

  factory ChatMessage.fromJson(Map<String, dynamic> json) {
    final reply = json['reply_to'];
    final rawAttachments = json['attachments'];
    final rawReactions = json['reactions'];
    return ChatMessage(
      id: asInt(json['id']) ?? 0,
      conversationId: asInt(json['conversation_id']) ?? 0,
      senderUserId: asInt(json['sender_user_id']),
      senderName: asText(json['sender_name'], fallback: 'Member'),
      body: asText(json['body']),
      kind: asText(json['kind'], fallback: 'text'),
      createdAt: asDate(json['created_at']),
      editedAt: asDate(json['edited_at']),
      replyToId: asInt(json['reply_to_id']),
      replyPreview:
          reply is Map ? asText(reply['body']) : null,
      deleted: json['deleted'] == true || json['deleted_at'] != null,
      starred: json['starred'] == true,
      pinned: json['pinned'] == true,
      reactions: rawReactions is List
          ? rawReactions
              .whereType<Map>()
              .map((r) => ChatReaction.fromJson(r.cast<String, dynamic>()))
              .toList()
          : const [],
      attachments: rawAttachments is List
          ? rawAttachments
              .whereType<Map>()
              .map((a) => ChatAttachment.fromJson(a.cast<String, dynamic>()))
              .toList()
          : const [],
    );
  }
}

class ChatContact {
  const ChatContact({
    required this.userId,
    required this.name,
    this.email = '',
    this.role = 'member',
  });

  final int userId;
  final String name;
  final String email;
  final String role;

  factory ChatContact.fromJson(Map<String, dynamic> json) => ChatContact(
        userId: asInt(json['user_id']) ?? asInt(json['id']) ?? 0,
        name: asText(json['name'], fallback: asText(json['email'], fallback: 'Member')),
        email: asText(json['email']),
        role: asText(json['role'], fallback: 'member'),
      );
}

class CallParticipantInfo {
  const CallParticipantInfo({
    required this.userId,
    required this.name,
    required this.status,
    this.online = false,
  });

  final int userId;
  final String name;
  final String status;
  final bool online;

  factory CallParticipantInfo.fromJson(Map<String, dynamic> json) =>
      CallParticipantInfo(
        userId: asInt(json['user_id']) ?? 0,
        name: asText(json['name'], fallback: 'Member'),
        status: asText(json['status'], fallback: 'invited'),
        online: json['online'] == true,
      );
}

class CallSession {
  const CallSession({
    required this.id,
    required this.conversationId,
    required this.kind,
    required this.status,
    required this.initiatorId,
    required this.initiatorName,
    this.conversationTitle = '',
    this.createdAt,
    this.acceptedAt,
    this.endedAt,
    this.myStatus,
    this.participants = const [],
  });

  final int id;
  final int conversationId;
  final String kind;
  final String status;
  final int initiatorId;
  final String initiatorName;
  final String conversationTitle;
  final DateTime? createdAt;
  final DateTime? acceptedAt;
  final DateTime? endedAt;
  final String? myStatus;
  final List<CallParticipantInfo> participants;

  bool get isActive => status == 'ringing' || status == 'active';
  bool get isIncoming =>
      status == 'ringing' && (myStatus == 'invited' || myStatus == null);

  factory CallSession.fromJson(Map<String, dynamic> json) {
    final rawParts = json['participants'];
    return CallSession(
      id: asInt(json['id']) ?? 0,
      conversationId: asInt(json['conversation_id']) ?? 0,
      kind: asText(json['kind'], fallback: 'audio'),
      status: asText(json['status'], fallback: 'ended'),
      initiatorId: asInt(json['initiator_id']) ?? 0,
      initiatorName: asText(json['initiator_name'], fallback: 'Member'),
      conversationTitle: asText(json['conversation_title']),
      createdAt: asDate(json['created_at']),
      acceptedAt: asDate(json['accepted_at']),
      endedAt: asDate(json['ended_at']),
      myStatus: json['my_status'] is String ? json['my_status'] as String : null,
      participants: rawParts is List
          ? rawParts
              .whereType<Map>()
              .map((p) => CallParticipantInfo.fromJson(p.cast<String, dynamic>()))
              .toList()
          : const [],
    );
  }
}

class IceConfig {
  const IceConfig({
    this.iceServers = const [],
    this.stunConfigured = false,
    this.turnConfigured = false,
    this.turnEphemeral = false,
    this.sfuConfigured = false,
    this.note = '',
  });

  final List<Map<String, dynamic>> iceServers;
  final bool stunConfigured;
  final bool turnConfigured;
  final bool turnEphemeral;
  final bool sfuConfigured;
  final String note;

  factory IceConfig.fromJson(Map<String, dynamic> json) {
    final servers = json['ice_servers'];
    final sfu = json['sfu'];
    return IceConfig(
      iceServers: servers is List
          ? servers
              .whereType<Map>()
              .map((s) => s.cast<String, dynamic>())
              .toList()
          : const [],
      stunConfigured: json['stun_configured'] == true,
      turnConfigured: json['turn_configured'] == true,
      turnEphemeral: json['turn_ephemeral'] == true,
      sfuConfigured: sfu is Map && sfu['configured'] == true,
      note: asText(json['note'], fallback: ''),
    );
  }
}

// ------------------------------------------------------ notifications & push

class NotificationItem {
  const NotificationItem({
    required this.id,
    required this.type,
    required this.title,
    this.body,
    this.severity = 'info',
    this.resourceType,
    this.resourceId,
    this.readAt,
    this.createdAt,
  });

  final int id;
  final String type;
  final String severity;
  final String title;
  final String? body;
  final String? resourceType;
  final String? resourceId;
  final DateTime? readAt;
  final DateTime? createdAt;

  bool get read => readAt != null;

  factory NotificationItem.fromJson(Map<String, dynamic> json) =>
      NotificationItem(
        id: asInt(json['id']) ?? 0,
        type: asText(json['type'], fallback: 'system'),
        severity: asText(json['severity'], fallback: 'info'),
        title: asText(json['title'], fallback: 'Notification'),
        body: json['body'] is String ? json['body'] as String : null,
        resourceType: json['resource_type'] is String
            ? json['resource_type'] as String
            : null,
        resourceId: json['resource_id']?.toString(),
        readAt: asDate(json['read_at']),
        createdAt: asDate(json['created_at']),
      );
}

class NotificationPrefs {
  const NotificationPrefs({
    this.alertSeverityMin = 'warning',
    this.quietHours = const {},
    this.emailEnabled = false,
    this.pushEnabled = false,
    this.smsEnabled = false,
    this.categories = const {},
    this.timezone = 'UTC',
  });

  final String alertSeverityMin;
  final Map<String, dynamic> quietHours;
  final bool emailEnabled;
  final bool pushEnabled;
  final bool smsEnabled;
  final Map<String, bool> categories;
  final String timezone;

  bool get quietEnabled => quietHours['enabled'] == true;
  bool get allowCritical => quietHours['allow_critical'] != false;

  NotificationPrefs copyWith({
    String? alertSeverityMin,
    Map<String, dynamic>? quietHours,
    bool? emailEnabled,
    bool? pushEnabled,
    bool? smsEnabled,
    Map<String, bool>? categories,
    String? timezone,
  }) =>
      NotificationPrefs(
        alertSeverityMin: alertSeverityMin ?? this.alertSeverityMin,
        quietHours: quietHours ?? this.quietHours,
        emailEnabled: emailEnabled ?? this.emailEnabled,
        pushEnabled: pushEnabled ?? this.pushEnabled,
        smsEnabled: smsEnabled ?? this.smsEnabled,
        categories: categories ?? this.categories,
        timezone: timezone ?? this.timezone,
      );

  factory NotificationPrefs.fromJson(Map<String, dynamic> json) {
    final rawCats = json['categories'];
    final rawQuiet = json['quiet_hours'];
    return NotificationPrefs(
      alertSeverityMin: asText(json['alert_severity_min'], fallback: 'warning'),
      quietHours: rawQuiet is Map
          ? rawQuiet.map((k, v) => MapEntry(k.toString(), v))
          : const {},
      emailEnabled: json['email_enabled'] == true,
      pushEnabled: json['push_enabled'] == true,
      smsEnabled: json['sms_enabled'] == true,
      categories: rawCats is Map
          ? rawCats.map((k, v) => MapEntry(k.toString(), v == true))
          : const {},
      timezone: asText(json['timezone'], fallback: 'UTC'),
    );
  }

  Map<String, dynamic> toJson() => {
        'alert_severity_min': alertSeverityMin,
        'quiet_hours': quietHours,
        'email_enabled': emailEnabled,
        'push_enabled': pushEnabled,
        'sms_enabled': smsEnabled,
        'categories': categories,
        'timezone': timezone,
      };
}

class PushDeviceInfo {
  const PushDeviceInfo({
    required this.id,
    required this.platform,
    required this.enabled,
    this.deviceName = '',
    this.revoked = false,
    this.failureCount = 0,
    this.lastSeenAt,
    this.lastSuccessAt,
    this.createdAt,
  });

  final int id;
  final String platform;
  final String deviceName;
  final bool enabled;
  final bool revoked;
  final int failureCount;
  final DateTime? lastSeenAt;
  final DateTime? lastSuccessAt;
  final DateTime? createdAt;

  factory PushDeviceInfo.fromJson(Map<String, dynamic> json) => PushDeviceInfo(
        id: asInt(json['id']) ?? 0,
        platform: asText(json['platform'], fallback: 'unknown'),
        deviceName: asText(json['device_name'], fallback: 'Device'),
        enabled: json['enabled'] == true,
        revoked: json['revoked'] == true,
        failureCount: asInt(json['failure_count']) ?? 0,
        lastSeenAt: asDate(json['last_seen_at']),
        lastSuccessAt: asDate(json['last_success_at']),
        createdAt: asDate(json['created_at']),
      );
}

class PushConfigInfo {
  const PushConfigInfo({
    this.webPushEnabled = false,
    this.vapidPublicKey,
    this.platforms = const {},
    this.pushEnabled = false,
    this.categories = const [],
    this.workerRunning = false,
  });

  final bool webPushEnabled;
  final String? vapidPublicKey;
  final Map<String, bool> platforms;
  final bool pushEnabled;
  final List<String> categories;
  final bool workerRunning;

  bool configuredFor(String platform) => platforms[platform] == true;

  factory PushConfigInfo.fromJson(Map<String, dynamic> json) {
    final web = json['web_push'];
    final rawPlatforms = json['platforms'];
    final rawCats = json['categories'];
    final platforms = <String, bool>{};
    if (rawPlatforms is Map) {
      rawPlatforms.forEach((key, value) {
        platforms[key.toString()] =
            value is Map && value['configured'] == true;
      });
    }
    return PushConfigInfo(
      webPushEnabled: web is Map && web['enabled'] == true,
      vapidPublicKey:
          web is Map && web['vapid_public_key'] is String
              ? web['vapid_public_key'] as String
              : null,
      platforms: platforms,
      pushEnabled: json['push_enabled'] == true,
      categories: rawCats is List
          ? rawCats.map((c) => c.toString()).toList()
          : const [],
      workerRunning: json['worker_running'] == true,
    );
  }
}

// --------------------------------------------------------------- field ops

class TrustTask {
  const TrustTask({
    required this.id,
    required this.farmId,
    required this.title,
    this.farmName = '',
    this.zoneId,
    this.zoneName,
    this.description,
    this.assigneeName,
    this.dueAt,
    this.priority = 'normal',
    this.status = 'open',
    this.createdAt,
    this.completedAt,
  });

  final int id;
  final int farmId;
  final String title;
  final String farmName;
  final int? zoneId;
  final String? zoneName;
  final String? description;
  final String? assigneeName;
  final DateTime? dueAt;
  final String priority;
  final String status;
  final DateTime? createdAt;
  final DateTime? completedAt;

  bool get done => status == 'done';
  bool get overdue =>
      dueAt != null && !done && dueAt!.isBefore(DateTime.now());

  factory TrustTask.fromJson(Map<String, dynamic> json) => TrustTask(
        id: asInt(json['id']) ?? 0,
        farmId: asInt(json['farm_id']) ?? 0,
        title: asText(json['title'], fallback: 'Task'),
        farmName: asText(json['farm_name']),
        zoneId: asInt(json['zone_id']),
        zoneName: json['zone_name'] is String ? json['zone_name'] as String : null,
        description:
            json['description'] is String ? json['description'] as String : null,
        assigneeName: json['assignee_name'] is String
            ? json['assignee_name'] as String
            : null,
        dueAt: asDate(json['due_at']),
        priority: asText(json['priority'], fallback: 'normal'),
        status: asText(json['status'], fallback: 'open'),
        createdAt: asDate(json['created_at']),
        completedAt: asDate(json['completed_at']),
      );
}

class WorkOrder {
  const WorkOrder({
    required this.id,
    required this.farmId,
    required this.type,
    required this.status,
    this.farmName = '',
    this.assigneeName,
    this.scheduledFor,
    this.completedAt,
    this.notes,
    this.checklist = const [],
    this.createdAt,
  });

  final int id;
  final int farmId;
  final String farmName;
  final String type;
  final String status;
  final String? assigneeName;
  final DateTime? scheduledFor;
  final DateTime? completedAt;
  final String? notes;
  final List<dynamic> checklist;
  final DateTime? createdAt;

  factory WorkOrder.fromJson(Map<String, dynamic> json) => WorkOrder(
        id: asInt(json['id']) ?? 0,
        farmId: asInt(json['farm_id']) ?? 0,
        farmName: asText(json['farm_name']),
        type: asText(json['type'], fallback: 'inspect'),
        status: asText(json['status'], fallback: 'open'),
        assigneeName: json['assignee_name'] is String
            ? json['assignee_name'] as String
            : null,
        scheduledFor: asDate(json['scheduled_for']),
        completedAt: asDate(json['completed_at']),
        notes: json['notes'] is String ? json['notes'] as String : null,
        checklist: json['checklist'] is List ? json['checklist'] as List : const [],
        createdAt: asDate(json['created_at']),
      );
}

// ------------------------------------------------------------------- AGRO

class AssistantThread {
  const AssistantThread({
    required this.id,
    required this.title,
    this.lastMessage,
    this.messageCount = 0,
    this.updatedAt,
  });

  final int id;
  final String title;
  final String? lastMessage;
  final int messageCount;
  final DateTime? updatedAt;

  factory AssistantThread.fromJson(Map<String, dynamic> json) {
    final last = json['last_message'];
    return AssistantThread(
      id: asInt(json['id']) ?? 0,
      title: asText(json['title'], fallback: 'AGRO conversation'),
      lastMessage: last is Map<String, dynamic>
          ? asText(last['content'], fallback: '')
          : null,
      messageCount: asInt(json['message_count']) ?? 0,
      updatedAt: asDate(json['updated_at']) ?? asDate(json['created_at']),
    );
  }
}

class AssistantMessage {
  const AssistantMessage({
    required this.id,
    required this.role,
    required this.content,
    this.citations = const [],
    this.degraded = false,
    this.provider = '',
    this.createdAt,
  });

  final int id;
  final String role;
  final String content;
  final List<String> citations;
  final bool degraded;
  final String provider;
  final DateTime? createdAt;

  bool get isUser => role == 'user';

  factory AssistantMessage.fromJson(Map<String, dynamic> json) {
    final meta = json['provider_meta'];
    final cites = json['citations'];
    return AssistantMessage(
      id: asInt(json['id']) ?? 0,
      role: asText(json['role'], fallback: 'assistant'),
      content: asText(json['content']),
      degraded: meta is Map<String, dynamic> && meta['degraded'] == true,
      provider: meta is Map<String, dynamic>
          ? asText(meta['provider'], fallback: 'deterministic')
          : 'deterministic',
      citations: cites is List
          ? cites
              .map((c) => c is Map
                  ? asText(c['label'], fallback: asText(c['source'], fallback: c.toString()))
                  : c.toString())
              .toList()
          : const [],
      createdAt: asDate(json['created_at']),
    );
  }
}
