import Database from 'better-sqlite3';

import {
  ROOT_LOCATIONS_TAG_ID,
  ROOT_TAG_ID,
} from '../../src/vendor/allusion/api/tag.ts';
import type { AllusionFixture } from './allusionFixture.ts';

const at = (iso: string): number => Date.parse(iso);

/** Seeds a deterministic set of rows for typed DTO read tests. */
export function seedReadFixture(fixture: AllusionFixture): void {
  const sqlite = new Database(fixture.dbPath);
  try {
    sqlite.transaction(() => {
      const insertTag = sqlite.prepare(`
        INSERT INTO tags (
          id, name, date_added, color, is_hidden, is_visible_inherited, is_header,
          description, file_count, is_file_count_dirty, modified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertTag.run(
        ROOT_TAG_ID,
        'Root',
        at('2024-01-01T00:00:00.000Z'),
        '',
        0,
        0,
        0,
        '',
        0,
        0,
        0,
      );
      insertTag.run(
        ROOT_LOCATIONS_TAG_ID,
        'Root Locations Tag',
        at('2024-01-01T00:00:00.000Z'),
        '',
        0,
        0,
        0,
        '',
        0,
        0,
        0,
      );
      insertTag.run(
        'tag-nature',
        'Nature',
        at('2024-01-02T03:04:05.000Z'),
        '#4caf50',
        1,
        1,
        0,
        'Outdoor scenes',
        1,
        0,
        0,
      );
      insertTag.run(
        'tag-birds',
        'Birds',
        at('2024-01-03T00:00:00.000Z'),
        '#2196f3',
        0,
        0,
        0,
        '',
        1,
        1,
        0,
      );
      insertTag.run(
        'tag-wallpapers',
        'Wallpapers',
        at('2024-01-04T00:00:00.000Z'),
        '#ff9800',
        0,
        0,
        1,
        '',
        2,
        0,
        0,
      );

      const insertSubTag = sqlite.prepare(
        'INSERT INTO sub_tags (tag_id, sub_tag_id, idx) VALUES (?, ?, ?)',
      );
      insertSubTag.run('tag-nature', 'tag-wallpapers', 0);
      insertSubTag.run('tag-nature', 'tag-birds', 1);

      const insertImplication = sqlite.prepare(
        'INSERT INTO tag_implications (tag_id, implied_tag_id) VALUES (?, ?)',
      );
      insertImplication.run('tag-nature', 'tag-wallpapers');
      insertImplication.run('tag-birds', 'tag-wallpapers');

      const insertAlias = sqlite.prepare(
        'INSERT INTO tag_aliases (tag_id, alias) VALUES (?, ?)',
      );
      insertAlias.run('tag-nature', 'Wild');
      insertAlias.run('tag-nature', 'Outdoors');

      const insertFile = sqlite.prepare(`
        INSERT INTO files (
          id, ino, location_id, relative_path, absolute_path, tag_sorting,
          date_added, date_modified, date_modified_os, date_last_indexed,
          name, extension, size, width, height, date_created, directory_path
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertFile.run(
        'file-1',
        'ino-1',
        'loc-root',
        'img10.jpg',
        '/photos/img10.jpg',
        'insertion',
        at('2024-02-01T10:00:00.000Z'),
        at('2024-02-02T10:00:00.000Z'),
        at('2024-02-03T10:00:00.000Z'),
        at('2024-02-04T10:00:00.000Z'),
        'img10.jpg',
        'jpg',
        2048,
        1920,
        1080,
        at('2024-01-20T10:00:00.000Z'),
        null,
      );
      insertFile.run(
        'file-2',
        'ino-2',
        'loc-root',
        'img2.jpg',
        '/photos/img2.jpg',
        'hierarchy',
        at('2024-03-01T10:00:00.000Z'),
        at('2024-03-02T10:00:00.000Z'),
        at('2024-03-03T10:00:00.000Z'),
        at('2024-03-04T10:00:00.000Z'),
        'img2.jpg',
        'jpg',
        1024,
        800,
        600,
        at('2024-02-20T10:00:00.000Z'),
        null,
      );

      const insertFileTag = sqlite.prepare(
        'INSERT INTO file_tags (file_id, tag_id) VALUES (?, ?)',
      );
      insertFileTag.run('file-1', 'tag-nature');
      insertFileTag.run('file-1', 'tag-birds');
      insertFileTag.run('file-2', 'tag-wallpapers');

      const insertExtraProperty = sqlite.prepare(
        'INSERT INTO extra_properties (id, type, name, date_added) VALUES (?, ?, ?, ?)',
      );
      insertExtraProperty.run(
        'ep-camera',
        'text',
        'Camera',
        at('2024-01-05T00:00:00.000Z'),
      );
      insertExtraProperty.run(
        'ep-rating',
        'number',
        'Rating',
        at('2024-01-06T00:00:00.000Z'),
      );

      const insertEpValue = sqlite.prepare(`
        INSERT INTO ep_values (file_id, ep_id, text_value, number_value, timestamp_value)
        VALUES (?, ?, ?, ?, ?)
      `);
      insertEpValue.run('file-1', 'ep-camera', 'Canon', null, null);
      insertEpValue.run('file-1', 'ep-rating', null, 5, null);
      insertEpValue.run('file-2', 'ep-rating', null, 3, null);

      const insertLocationNode = sqlite.prepare(
        'INSERT INTO location_nodes (id, parent_id, path) VALUES (?, ?, ?)',
      );
      insertLocationNode.run('loc-root', null, '/photos');
      insertLocationNode.run('loc-2024', 'loc-root', '2024');
      insertLocationNode.run('loc-2024-summer', 'loc-2024', 'summer');
      insertLocationNode.run('loc-2024-winter', 'loc-2024', 'winter');

      sqlite
        .prepare(
          'INSERT INTO locations (node_id, date_added, idx, is_watching_files) VALUES (?, ?, ?, ?)',
        )
        .run('loc-root', at('2024-01-10T08:00:00.000Z'), 0, 1);

      const insertSubLocation = sqlite.prepare(
        'INSERT INTO sub_locations (node_id, is_excluded) VALUES (?, ?)',
      );
      insertSubLocation.run('loc-2024', 0);
      insertSubLocation.run('loc-2024-summer', 0);
      insertSubLocation.run('loc-2024-winter', 1);

      const insertLocationTag = sqlite.prepare(
        'INSERT INTO location_tags (node_id, tag_id) VALUES (?, ?)',
      );
      insertLocationTag.run('loc-root', 'tag-nature');
      insertLocationTag.run('loc-2024', 'tag-wallpapers');
      insertLocationTag.run('loc-2024-summer', 'tag-birds');

      sqlite
        .prepare('INSERT INTO saved_searches (id, name, idx) VALUES (?, ?, ?)')
        .run('search-1', 'Camera picks', 0);

      const insertSearchGroup = sqlite.prepare(`
        INSERT INTO search_groups (id, name, saved_search_id, parent_group_id, idx, conjunction)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      insertSearchGroup.run('search-root', 'Root', 'search-1', null, 0, 'and');
      insertSearchGroup.run('search-child', 'JPG', 'search-1', 'search-root', 0, 'or');

      const insertCriteria = sqlite.prepare(`
        INSERT INTO search_criteria (id, group_id, idx, key, value_type, operator, json_value)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      insertCriteria.run(
        'crit-root-date',
        'search-root',
        0,
        'dateModified',
        'date',
        'greaterThanOrEquals',
        JSON.stringify('2024-02-01T10:00:00.000Z'),
      );
      insertCriteria.run(
        'crit-child-string',
        'search-child',
        0,
        'extension',
        'string',
        'equals',
        JSON.stringify('jpg'),
      );
      insertCriteria.run(
        'crit-child-date',
        'search-child',
        1,
        'dateCreated',
        'date',
        'smallerThan',
        JSON.stringify('2024-02-01T00:00:00.000Z'),
      );

      const insertPalette = sqlite.prepare(
        'INSERT INTO tag_palettes (id, name, idx) VALUES (?, ?, ?)',
      );
      insertPalette.run('palette-1', 'Favorites', 0);
      insertPalette.run('palette-2', 'Recent', 1);

      const insertPaletteItem = sqlite.prepare(
        'INSERT INTO tag_palette_items (palette_id, tag_id, idx) VALUES (?, ?, ?)',
      );
      insertPaletteItem.run('palette-1', 'tag-wallpapers', 0);
      insertPaletteItem.run('palette-1', 'tag-nature', 1);
      insertPaletteItem.run('palette-2', 'tag-birds', 0);
    })();
  } finally {
    sqlite.close();
  }
}
