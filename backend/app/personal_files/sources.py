"""Stable references between files, chat sessions and automation runs."""
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import select

from app.uploads.service import Upload
from .entries import Entry, attach_upload, get_entry, lock_tree, origin_entry, owned, source_folder


def chat_origin(session_id, upload_id=None):
    origin = f"chat/{session_id}"
    return f"{origin}/{upload_id}" if upload_id else origin


def automation_origin(run_id):
    return f"automation/{run_id}"


def conversation_folder(db, actor, conversation, additions=(), *, ensure=False):
    """Adopt older attachments once, keeping moved entries and deletion records intact."""
    from app.chat import ChatTurn

    additions = set(additions)
    key = chat_origin(conversation.id)
    selected = conversation.workspace_folder_id
    if selected:
        if additions or ensure:
            lock_tree(db, actor)
            folder = get_entry(db, actor, selected, directory=True)
        else:
            try:
                return get_entry(db, actor, selected, directory=True)
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                return None
    else:
        folder = origin_entry(db, actor, key)
        if folder is not None and not additions and not ensure:
            return folder
    earliest = None
    if folder is None:
        history = select(ChatTurn.attachments, ChatTurn.created_at).where(ChatTurn.conversation_id == conversation.id)
        for files, created_at in db.execute(history.order_by(ChatTurn.created_at, ChatTurn.id)).yield_per(100):
            if files:
                earliest = earliest or created_at
                additions.update(UUID(file["id"]) for file in files if file.get("id") and not file.get("personal_entry_id"))
    if not additions and not ensure:
        return folder
    lock_tree(db, actor)
    uploads = list(db.scalars(select(Upload).where(
        Upload.id.in_(additions), Upload.tenant_id == actor.tenant_id,
        Upload.user_id == actor.user_id, Upload.status == "completed",
    ).order_by(Upload.name, Upload.id)))
    keys = {upload.id: chat_origin(conversation.id, upload.id) for upload in uploads}
    known = set(db.scalars(select(Entry.origin_key).where(*owned(actor), Entry.origin_key.in_(keys.values()))))
    new_files = [upload for upload in uploads if keys[upload.id] not in known]
    if not selected:
        if not new_files and not ensure:
            return origin_entry(db, actor, key)
        folder = source_folder(db, actor, key, conversation.agent_name, earliest, restore=True)
    for upload in new_files:
        attach_upload(db, actor, folder.id, upload, chat_origin(conversation.id, upload.id))
    return folder
