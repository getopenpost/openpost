-- Built-in themes are now a style worn in a colour, identified as
-- "<style>-<color>" at version 1. The five palettes from 0063 were all the
-- dithered style, so each moves to Dithered in its own colour. Workspaces
-- pinned to any other built-in follow their organization default again, and
-- other built-in organization defaults become dither-orange, the default.

UPDATE workspace_theme_assignments
SET reference_id = CASE reference_id
    WHEN 'moss' THEN 'dither-green'
    WHEN 'studio' THEN 'dither-blue'
    WHEN 'iris' THEN 'dither-violet'
    WHEN 'graphite' THEN 'dither-graphite'
    ELSE 'dither-orange'
  END,
  reference_version = 1
WHERE reference_kind = 'built_in'
  AND reference_id IN ('workshop', 'moss', 'studio', 'iris', 'graphite');

DELETE FROM workspace_theme_assignments
WHERE reference_kind = 'built_in'
  AND reference_id NOT IN ('dither-orange', 'dither-green', 'dither-blue', 'dither-violet', 'dither-graphite');

UPDATE organization_theme_settings
SET default_reference_id = CASE default_reference_id
    WHEN 'moss' THEN 'dither-green'
    WHEN 'studio' THEN 'dither-blue'
    WHEN 'iris' THEN 'dither-violet'
    WHEN 'graphite' THEN 'dither-graphite'
    ELSE 'dither-orange'
  END,
  default_reference_version = 1
WHERE default_reference_kind = 'built_in';
