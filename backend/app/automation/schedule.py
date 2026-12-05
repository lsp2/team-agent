"""Frequency definitions and UTC scheduling for automation tasks."""
from calendar import monthrange
from datetime import date, datetime, time, timedelta, timezone
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, model_validator

Weekday = Annotated[int, Field(strict=True, ge=1, le=7)]
Clock = Annotated[str, Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")]
SECONDS = {"second": 1, "minute": 60, "hour": 3600}


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Periodic(StrictModel):
    kind: Literal["periodic"]
    period: Literal["day", "week", "month", "year"]
    time: Clock
    weekday: Weekday | None = None
    day: Annotated[int, Field(strict=True, ge=1, le=31)] | None = None
    month: Annotated[int, Field(strict=True, ge=1, le=12)] | None = None

    @model_validator(mode="after")
    def validate_calendar(self):
        if (self.weekday is not None) != (self.period == "week"):
            raise ValueError("周周期需指定星期")
        if (self.day is not None) != (self.period in {"month", "year"}):
            raise ValueError("月或年周期需指定日期")
        if (self.month is not None) != (self.period == "year"):
            raise ValueError("年周期需指定月份")
        if self.month is not None and self.day > monthrange(2000, self.month)[1]:
            raise ValueError("月日组合无效")
        return self

    def includes(self, day: date) -> bool:
        return ((self.weekday is None or day.isoweekday() == self.weekday)
                and (self.day is None or day.day == self.day)
                and (self.month is None or day.month == self.month))


class Interval(StrictModel):
    kind: Literal["interval"]
    every: Annotated[int, Field(strict=True, ge=1)]
    unit: Literal["hour", "minute", "second"]
    weekdays: list[Weekday] = Field(default_factory=list, max_length=7)


class Once(StrictModel):
    kind: Literal["once"]
    date: date
    time: Clock


Schedule = Annotated[Periodic | Interval | Once, Field(discriminator="kind")]


def utc(value: datetime) -> datetime:
    # SQLite fixtures return naive timestamps for DateTime(timezone=True).
    return value.replace(tzinfo=value.tzinfo or timezone.utc).astimezone(timezone.utc)


def clock_on(day: date, text: str, zone: ZoneInfo) -> datetime | None:
    local_time = datetime.combine(day, time.fromisoformat(text), zone)
    instant = local_time.astimezone(timezone.utc)
    return instant if instant.astimezone(zone).replace(tzinfo=None) == local_time.replace(tzinfo=None) else None


def allowed_day(schedule: Schedule, zone_name: str, instant: datetime) -> bool:
    if isinstance(schedule, Interval) and schedule.weekdays:
        return utc(instant).astimezone(ZoneInfo(zone_name)).isoweekday() in schedule.weekdays
    return True


def next_run(schedule: Schedule, zone_name: str, after: datetime) -> datetime | None:
    zone = ZoneInfo(zone_name)
    after = utc(after)
    if isinstance(schedule, Interval):
        try:
            instant = after + timedelta(seconds=schedule.every * SECONDS[schedule.unit])
        except OverflowError:
            return None
        day = instant.astimezone(zone).date()
        if not schedule.weekdays or day.isoweekday() in schedule.weekdays:
            return instant
        for offset in range(1, 8):
            allowed = day + timedelta(days=offset)
            if allowed.isoweekday() in schedule.weekdays:
                return datetime.combine(allowed, time.min, zone).astimezone(timezone.utc)
    if isinstance(schedule, Once):
        instant = clock_on(schedule.date, schedule.time, zone)
        return instant if instant is not None and instant > after else None

    today = after.astimezone(zone).date()
    # February 29 can be eight years away at a non-leap century boundary.
    for offset in range(366 * 9):
        day = today + timedelta(days=offset)
        if schedule.includes(day) and (instant := clock_on(day, schedule.time, zone)) is not None and instant > after:
            return instant
    return None
