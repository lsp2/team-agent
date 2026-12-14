from fastapi import Query
from sqlalchemy import func, select


class Page:
    def __init__(self, offset: int = Query(0, ge=0), limit: int | None = Query(None, ge=1, le=100)):
        self.offset = offset
        self.limit = limit

    def apply(self, session, query):
        if self.limit is None:
            return query, None
        total = session.scalar(select(func.count()).select_from(query.order_by(None).subquery()))
        return query.offset(self.offset).limit(self.limit), total
