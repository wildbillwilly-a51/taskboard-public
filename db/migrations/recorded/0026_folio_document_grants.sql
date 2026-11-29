SET LOCAL search_path = public, pg_catalog;
SET LOCAL lock_timeout = '15s';

-- Unplaced creation is intentionally open. Losing a placement is a different
-- operation. Personal/shared notes can fall back to the author. A note that
-- had board access can lose every grant, including its author's.
ALTER TABLE notes ADD COLUMN folio_unplaced_access TEXT NOT NULL DEFAULT 'workspace'
  CHECK (folio_unplaced_access IN ('workspace', 'personal', 'restricted'));

WITH placed AS (
  SELECT c.note_id, bool_or(s.kind IN ('board', 'task')) AS uses_board
  FROM folio_connections c JOIN folio_spaces s ON s.id = c.space_id
  GROUP BY c.note_id
)
UPDATE notes n SET folio_unplaced_access =
  CASE WHEN placed.uses_board THEN 'restricted' ELSE 'personal' END
FROM placed WHERE n.id = placed.note_id;

CREATE FUNCTION folio_record_placement_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE uses_board BOOLEAN;
BEGIN
  SELECT kind IN ('board', 'task') INTO uses_board
  FROM folio_spaces WHERE id = NEW.space_id;
  IF uses_board THEN
    UPDATE notes SET folio_unplaced_access = 'restricted'
    WHERE id = NEW.note_id AND folio_unplaced_access <> 'restricted';
  ELSE
    UPDATE notes SET folio_unplaced_access = 'personal'
    WHERE id = NEW.note_id AND folio_unplaced_access = 'workspace';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER folio_record_placement_scope
  AFTER INSERT OR UPDATE OF note_id, space_id ON folio_connections
  FOR EACH ROW EXECUTE FUNCTION folio_record_placement_scope();

-- Archive and recycle affect navigation only. Keep them out of authorization.
CREATE VIEW folio_document_grants AS
SELECT c.note_id, c.space_id, s.kind, COALESCE(s.board_id, t.board_id) AS board_id
FROM folio_connections c
JOIN folio_spaces s ON s.id = c.space_id
LEFT JOIN tasks t ON t.id = s.task_id
UNION ALL
SELECT n.id, NULL::uuid,
  CASE WHEN n.folio_unplaced_access = 'workspace' THEN 'shared' ELSE 'personal' END,
  NULL::uuid
FROM notes n
WHERE n.folio_kind = 'document' AND n.folio_unplaced_access <> 'restricted'
  AND NOT EXISTS (SELECT 1 FROM folio_connections c WHERE c.note_id = n.id);
