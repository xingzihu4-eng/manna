package com.tongxing.personal;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * 同行读经 · 手机系统日历提醒同步助手（v6.5.2）：
 * - 直接写入手机自带系统日历（ColorOS / HyperOS / 鸿蒙 / 原生 Android 均享最高系统级白名单，断网/划掉后台/重启手机均准时提醒）；
 * - 采用“滚动起点的单条每日重复日程”策略：
 *   1. 今日未读且未过设定时间：日程从「今天 HH:mm」起每日重复，到点准时弹窗响铃；
 *   2. 今日一经打卡读完：静默删除旧日程并重建为从「明天 HH:mm」起每日重复——今晚绝对不提醒，明晚及以后继续自动提醒；
 *   3. 关闭提醒总开关：静默删除该日程，系统日历恢复干净。
 */
public class CalendarReminderHelper {
    public static final String PREFS_NAME = "tongxing_calendar_reminder_prefs";
    public static final String KEY_EVENT_ID = "calendar_event_id";
    public static final String KEY_CALENDAR_ID = "calendar_id";
    public static final String KEY_NEXT_TRIGGER_MS = "next_trigger_ms";
    public static final String KEY_LAST_SYNC_MSG = "last_sync_msg";

    public static final String EVENT_TITLE = "同行读经 · 今日读经提醒";
    public static final String EVENT_DESC = "今天还没有读经打卡哦，点开「同行读经」安静读几章吧。";

    public static boolean hasCalendarPermission(Context context) {
        if (context == null) return false;
        return context.checkSelfPermission(Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED
                && context.checkSelfPermission(Manifest.permission.WRITE_CALENDAR) == PackageManager.PERMISSION_GRANTED;
    }

    public static String formatToday() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    public static String getLastSyncStatus(Context context) {
        if (context == null) return "";
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getString(KEY_LAST_SYNC_MSG, "");
    }

    /** 查找手机上最适合写入的可写系统日历（优先主日历与本地离线日历，兼容一加 ColorOS 等国产 ROM） */
    public static long findWritableCalendarId(Context context) {
        ContentResolver cr = context.getContentResolver();
        String[] projection = new String[]{
                CalendarContract.Calendars._ID,
                CalendarContract.Calendars.IS_PRIMARY,
                CalendarContract.Calendars.VISIBLE,
                CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
                CalendarContract.Calendars.ACCOUNT_TYPE,
                CalendarContract.Calendars.CALENDAR_DISPLAY_NAME
        };

        long bestId = -1L;
        int bestScore = -1;
        Cursor cursor = null;
        try {
            cursor = cr.query(CalendarContract.Calendars.CONTENT_URI, projection, null, null, null);
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    long id = cursor.getLong(0);
                    int isPrimary = cursor.isNull(1) ? 0 : cursor.getInt(1);
                    int visible = cursor.isNull(2) ? 1 : cursor.getInt(2);
                    int access = cursor.isNull(3) ? CalendarContract.Calendars.CAL_ACCESS_OWNER : cursor.getInt(3);
                    String accountType = cursor.isNull(4) ? "" : cursor.getString(4);
                    String displayName = cursor.isNull(5) ? "" : cursor.getString(5);

                    if (access < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR) {
                        continue;
                    }

                    int score = 10;
                    if (visible == 1) score += 40;
                    if (isPrimary == 1) score += 100;

                    String lowerType = accountType != null ? accountType.toLowerCase(Locale.US) : "";
                    String lowerName = displayName != null ? displayName.toLowerCase(Locale.US) : "";
                    if (CalendarContract.ACCOUNT_TYPE_LOCAL.equalsIgnoreCase(accountType)
                            || lowerType.contains("local")
                            || lowerType.contains("coloros")
                            || lowerType.contains("oplus")
                            || lowerType.contains("oppo")
                            || lowerType.contains("oneplus")
                            || lowerName.contains("本地")
                            || lowerName.contains("我的日历")
                            || lowerName.contains("手机")) {
                        score += 50;
                    }

                    if (score > bestScore) {
                        bestScore = score;
                        bestId = id;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Exception ignored) {}
            }
        }
        return bestId;
    }

    /** 清理本应用写入的所有旧提醒日程，确保系统日历不出现重复项 */
    public static void deleteExistingReminderEvents(Context context) {
        if (context == null || !hasCalendarPermission(context)) return;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        ContentResolver cr = context.getContentResolver();

        long savedEventId = prefs.getLong(KEY_EVENT_ID, -1L);
        if (savedEventId > 0L) {
            try {
                Uri deleteUri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, savedEventId);
                cr.delete(deleteUri, null, null);
            } catch (Exception ignored) {
            }
        }

        try {
            cr.delete(
                    CalendarContract.Events.CONTENT_URI,
                    CalendarContract.Events.TITLE + " = ?",
                    new String[]{EVENT_TITLE}
            );
        } catch (Exception ignored) {
        }

        prefs.edit()
                .remove(KEY_EVENT_ID)
                .remove(KEY_NEXT_TRIGGER_MS)
                .apply();
    }

    /**
     * 同步系统日历提醒：
     * - enabled = false：删除日历中的提醒日程；
     * - enabled = true：根据「今日是否已读」和当前时间决定起点是今天还是明天，写入每日重复日程 + 准点响铃提醒。
     */
    public static String syncCalendarReminder(Context context, boolean enabled, int hour, int minute, String lastReadDate) {
        if (context == null) return "ERROR";
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);

        if (!hasCalendarPermission(context)) {
            if (!enabled) {
                prefs.edit()
                        .remove(KEY_EVENT_ID)
                        .remove(KEY_NEXT_TRIGGER_MS)
                        .putString(KEY_LAST_SYNC_MSG, "已关闭系统日历提醒")
                        .apply();
                return "DISABLED";
            }
            prefs.edit().putString(KEY_LAST_SYNC_MSG, "未授予日历权限，请点击下方按钮授权").apply();
            return "NO_PERMISSION";
        }

        deleteExistingReminderEvents(context);

        if (!enabled) {
            prefs.edit().putString(KEY_LAST_SYNC_MSG, "已关闭并清除系统日历提醒").apply();
            return "DISABLED";
        }

        long calId = findWritableCalendarId(context);
        if (calId <= 0L) {
            prefs.edit().putString(KEY_LAST_SYNC_MSG, "未找到可用的本地系统日历，请先打开一次手机自带「日历」后再试").apply();
            return "NO_CALENDAR";
        }

        int safeHour = Math.max(0, Math.min(23, hour));
        int safeMinute = Math.max(0, Math.min(59, minute));
        String timeStr = String.format(Locale.US, "%02d:%02d", safeHour, safeMinute);

        Calendar startCal = Calendar.getInstance();
        startCal.set(Calendar.HOUR_OF_DAY, safeHour);
        startCal.set(Calendar.MINUTE, safeMinute);
        startCal.set(Calendar.SECOND, 0);
        startCal.set(Calendar.MILLISECOND, 0);

        String today = formatToday();
        boolean readToday = today.equals(lastReadDate);
        long now = System.currentTimeMillis();
        boolean startsTomorrow = false;

        if (readToday || startCal.getTimeInMillis() <= now + 5000L) {
            startCal.add(Calendar.DAY_OF_YEAR, 1);
            startsTomorrow = true;
        }

        long startMs = startCal.getTimeInMillis();
        ContentResolver cr = context.getContentResolver();

        try {
            ContentValues eventValues = new ContentValues();
            eventValues.put(CalendarContract.Events.CALENDAR_ID, calId);
            eventValues.put(CalendarContract.Events.TITLE, EVENT_TITLE);
            eventValues.put(CalendarContract.Events.DESCRIPTION, EVENT_DESC);
            eventValues.put(CalendarContract.Events.DTSTART, startMs);
            eventValues.put(CalendarContract.Events.DURATION, "PT5M");
            eventValues.put(CalendarContract.Events.RRULE, "FREQ=DAILY");
            eventValues.put(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().getID());
            eventValues.put(CalendarContract.Events.HAS_ALARM, 1);
            eventValues.put(CalendarContract.Events.AVAILABILITY, CalendarContract.Events.AVAILABILITY_FREE);

            Uri eventUri = cr.insert(CalendarContract.Events.CONTENT_URI, eventValues);
            if (eventUri == null) {
                prefs.edit().putString(KEY_LAST_SYNC_MSG, "写入系统日历失败，请检查日历权限").apply();
                return "INSERT_FAILED";
            }

            long eventId = ContentUris.parseId(eventUri);
            ContentValues remValues = new ContentValues();
            remValues.put(CalendarContract.Reminders.EVENT_ID, eventId);
            remValues.put(CalendarContract.Reminders.MINUTES, 0);
            remValues.put(CalendarContract.Reminders.METHOD, CalendarContract.Reminders.METHOD_ALERT);
            cr.insert(CalendarContract.Reminders.CONTENT_URI, remValues);

            String statusMsg;
            if (readToday) {
                statusMsg = "今日已读，今晚免打扰 · 下次提醒：明天 " + timeStr;
            } else if (startsTomorrow) {
                statusMsg = "已同步系统日历 · 下次提醒：明天 " + timeStr;
            } else {
                statusMsg = "已同步系统日历 · 下次提醒：今天 " + timeStr;
            }

            prefs.edit()
                    .putLong(KEY_EVENT_ID, eventId)
                    .putLong(KEY_CALENDAR_ID, calId)
                    .putLong(KEY_NEXT_TRIGGER_MS, startMs)
                    .putString(KEY_LAST_SYNC_MSG, statusMsg)
                    .apply();

            return "OK";
        } catch (Exception e) {
            prefs.edit().putString(KEY_LAST_SYNC_MSG, "同步系统日历异常：" + e.getMessage()).apply();
            return "ERROR";
        }
    }

    /** 打开手机系统日历定位到已创建的读经提醒日程 */
    public static boolean openSystemCalendar(Context context) {
        if (context == null) return false;
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long eventId = prefs.getLong(KEY_EVENT_ID, -1L);
        long triggerMs = prefs.getLong(KEY_NEXT_TRIGGER_MS, System.currentTimeMillis());

        if (eventId > 0L) {
            try {
                Uri eventUri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId);
                Intent intent = new Intent(Intent.ACTION_VIEW).setData(eventUri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
                return true;
            } catch (Exception ignored) {
            }
        }

        try {
            Uri.Builder builder = CalendarContract.CONTENT_URI.buildUpon().appendPath("time");
            ContentUris.appendId(builder, triggerMs > 0L ? triggerMs : System.currentTimeMillis());
            Intent intent = new Intent(Intent.ACTION_VIEW).setData(builder.build());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }
}
