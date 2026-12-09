"""Document storage interface (Phase 2).

Local filesystem implementation. The interface — save/read/delete/exists
over tenant-prefixed string keys — is deliberately storage-agnostic so
an S3-compatible implementation can replace `LocalStorage` in Phase 6
without changing callers. **S3 is NOT live in Phase 2**: files are stored
under `settings.storage_path` (default `./storage`, `/tmp` in tests via
env override). Uploaded files are never committed (`storage/` is in
.gitignore).

Keys are always built by the application from the resolved organisation
(`org/<organisation_id>/documents/<document_id>/...`), never from a
client-supplied path. `save` rejects keys containing `..` or absolute
paths so a crafted key cannot escape the storage root.
"""
from pathlib import Path

from app.core.config import get_settings


class LocalStorage:
    """Filesystem-backed storage rooted at `base_path`."""

    def __init__(self, base_path: str | Path):
        self.base_path = Path(base_path)

    def _resolve(self, key: str) -> Path:
        if key.startswith("/") or ".." in Path(key).parts:
            raise ValueError("Invalid storage key")
        path = (self.base_path / key).resolve()
        if not str(path).startswith(str(self.base_path.resolve())):
            raise ValueError("Invalid storage key")
        return path

    def save(self, key: str, data: bytes) -> str:
        path = self._resolve(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return key

    def read(self, key: str) -> bytes:
        return self._resolve(key).read_bytes()

    def exists(self, key: str) -> bool:
        return self._resolve(key).is_file()

    def delete(self, key: str) -> bool:
        path = self._resolve(key)
        if path.is_file():
            path.unlink()
            return True
        return False


def get_storage() -> LocalStorage:
    return LocalStorage(get_settings().storage_path)


def document_key(organisation_id: str, document_id: str, revision_number: int, filename: str) -> str:
    """Tenant-prefixed key for one document revision's file."""
    safe_name = Path(filename).name or "file"
    return f"org/{organisation_id}/documents/{document_id}/r{revision_number}/{safe_name}"
