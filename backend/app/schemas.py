from typing import Literal
from pydantic import BaseModel, Field


class Message(BaseModel):
    role: Literal["system", "assistant", "user"]
    content: str


class Chat(BaseModel):
    model: str = Field(min_length=1)
    messages: list[Message] = Field(min_length=1)


class Embedding(BaseModel):
    model: str = Field(min_length=1)
    input: list[str] = Field(min_length=1)


class Document(BaseModel):
    name: str = Field(min_length=1)
    content: str = Field(min_length=1)


class Search(BaseModel):
    query: str = Field(min_length=1)
    base_ids: list[str] = Field(default_factory=list)
    limit: int = Field(default=10, ge=1, le=100)


class ModelEntry(BaseModel):
    id: str


class ModelList(BaseModel):
    data: list[ModelEntry]


class Answer(BaseModel):
    message: Message
    finish_reason: str | None = Field(default=None, exclude=True)


class ChatResult(BaseModel):
    choices: list[Answer]


class Vector(BaseModel):
    embedding: list[float]


class EmbeddingResult(BaseModel):
    data: list[Vector]


class Items(BaseModel):
    items: list[dict]


class Hits(BaseModel):
    hits: list[dict]


class Health(BaseModel):
    status: str


class Created(BaseModel):
    id: str


class DocumentPayload(BaseModel):
    name: str = Field(min_length=1, max_length=256)
    content: str = Field(min_length=1)
