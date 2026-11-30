-- The built-in catalogue is now five palettes on one shared recipe:
-- workshop (v4), moss (v1), studio (v3), iris (v1), and graphite (v1).
-- Dither Moss continues as Moss and Studio moves to its new revision.
-- Workspaces pinned to any other retired built-in follow their organization
-- default again, and retired organization defaults become Workshop.
--
-- This is v7 migration 185 (v7.45.0). Databases and SQLite files that v7
-- left at 184 or earlier move here; on one v7.45.0 already moved, and on a
-- fresh database, every statement matches nothing.

UPDATE workspace_theme_assignments
SET reference_id = 'moss', reference_version = 1
WHERE reference_kind = 'built_in' AND reference_id = 'dither-moss';

UPDATE workspace_theme_assignments
SET reference_version = 3
WHERE reference_kind = 'built_in' AND reference_id = 'studio';

UPDATE workspace_theme_assignments
SET reference_version = 4
WHERE reference_kind = 'built_in' AND reference_id = 'workshop';

DELETE FROM workspace_theme_assignments
WHERE reference_kind = 'built_in'
  AND reference_id NOT IN ('workshop', 'moss', 'studio', 'iris', 'graphite');

UPDATE organization_theme_settings
SET default_reference_id = 'moss', default_reference_version = 1
WHERE default_reference_kind = 'built_in' AND default_reference_id = 'dither-moss';

UPDATE organization_theme_settings
SET default_reference_version = 3
WHERE default_reference_kind = 'built_in' AND default_reference_id = 'studio';

UPDATE organization_theme_settings
SET default_reference_id = 'workshop', default_reference_version = 4
WHERE default_reference_kind = 'built_in'
  AND default_reference_id NOT IN ('moss', 'studio', 'iris', 'graphite');
