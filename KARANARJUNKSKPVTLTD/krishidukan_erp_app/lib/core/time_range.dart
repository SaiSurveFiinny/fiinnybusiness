/// ERP periods follow the India business calendar on every device.
/// UTC midnight is used as the representation of a calendar day.
DateTime erpDay(DateTime instant) {
  final india = instant.toUtc().add(const Duration(hours: 5, minutes: 30));
  return DateTime.utc(india.year, india.month, india.day);
}

enum TimeRange { today, week, month, quarter, all, custom }

extension TimeRangeX on TimeRange {
  String get label => switch (this) {
        TimeRange.today => 'Today',
        TimeRange.week => 'This week',
        TimeRange.month => 'This month',
        TimeRange.quarter => 'This quarter',
        TimeRange.all => 'All time',
        TimeRange.custom => 'Custom',
      };

  /// Inclusive calendar-day start of the window, matching AnalyticsPage.tsx.
  /// Not meaningful for [TimeRange.custom] — that window comes from the picked
  /// dates instead (see DateWindow.forRange).
  DateTime from(DateTime now) => switch (this) {
        TimeRange.today => DateTime.utc(now.year, now.month, now.day),
        TimeRange.week => _weekStart(now),
        TimeRange.month => DateTime.utc(now.year, now.month, 1),
        TimeRange.quarter =>
          DateTime.utc(now.year, (now.month - 1) ~/ 3 * 3 + 1, 1),
        TimeRange.all => DateTime.utc(1),
        TimeRange.custom => now,
      };
}

DateTime _weekStart(DateTime now) {
  final monday = now.subtract(Duration(days: now.weekday - 1));
  return DateTime.utc(monday.year, monday.month, monday.day);
}

/// The resolved [from, to] bounds a bill's date is checked against, inclusive
/// on both ends.
class DateWindow {
  const DateWindow(this.from, this.to);

  final DateTime from;
  final DateTime to;

  bool contains(DateTime d) => !d.isBefore(from) && !d.isAfter(to);

  static DateWindow forRange(TimeRange range,
      {DateTime? customFrom, DateTime? customTo}) {
    final now = erpDay(DateTime.now());
    if (range == TimeRange.custom && customFrom != null && customTo != null) {
      return DateWindow(
        DateTime.utc(customFrom.year, customFrom.month, customFrom.day),
        DateTime.utc(customTo.year, customTo.month, customTo.day),
      );
    }
    return DateWindow(range.from(now), now);
  }
}
