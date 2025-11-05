#!/usr/bin/env node

/**
 * SQLite WAL and VACUUM Test Harness
 *
 * This script validates the findings from:
 * https://www.theunterminatedstring.com/sqlite-vacuuming/
 *
 * Tests the interaction between VACUUM, WAL mode, and checkpointing
 * using better-sqlite3 with real file size measurements.
 */

const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

// Configuration
const TEST_DIR = path.join(__dirname, '.test-sqlite-vacuum');
const DB_PATH = path.join(TEST_DIR, 'test.db');
const WAL_PATH = `${DB_PATH}-wal`;
const SHM_PATH = `${DB_PATH}-shm`;
const MB = 1024 * 1024;
const PAGE_SIZE = 4096;

// Realistic test data generators
function generateString(length) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

function generateRowData(targetSizeBytes) {
  // Calculate how much data we need in variable-length fields
  // Fixed overhead: ~200 bytes for integers, floats, small strings
  const variableDataSize = targetSizeBytes - 200;

  // Distribute across 3 large text fields (like file paths, descriptions, metadata)
  const largeFieldSize = Math.floor(variableDataSize / 3);
  const mediumFieldSize = Math.floor(variableDataSize / 20);

  return {
    // IDs and counters
    asset_id: Math.floor(Math.random() * 1000000),
    file_id: Math.floor(Math.random() * 1000000),
    folder_id: Math.floor(Math.random() * 10000),

    // Timestamps (as integers - Unix epoch)
    captured_at: Date.now() - Math.floor(Math.random() * 365 * 86400 * 1000),
    imported_at: Date.now(),
    modified_at: Date.now(),

    // Dimensions and sizes
    width: Math.floor(Math.random() * 8000),
    height: Math.floor(Math.random() * 6000),
    file_size_bytes: Math.floor(Math.random() * 50 * MB),

    // Floats - GPS, ratings, etc
    latitude: (Math.random() - 0.5) * 180,
    longitude: (Math.random() - 0.5) * 360,
    rating: Math.random() * 5,
    exposure_time: Math.random() * 30,
    f_number: 1.4 + Math.random() * 20,
    iso_speed: 100 + Math.floor(Math.random() * 6300),
    focal_length: Math.random() * 600,

    // Variable-length strings (this is where fragmentation happens)
    file_path: generateString(mediumFieldSize),
    original_path: generateString(mediumFieldSize),
    description: generateString(largeFieldSize),
    metadata_json: generateString(largeFieldSize),
    tags_json: generateString(largeFieldSize),

    // Medium strings
    camera_make: generateString(50),
    camera_model: generateString(100),
    lens_model: generateString(100),
    software: generateString(80),

    // Small strings
    mime_type: 'image/jpeg',
    orientation: ['landscape', 'portrait', 'square'][Math.floor(Math.random() * 3)],

    // Boolean flags (stored as integers)
    is_favorite: Math.random() > 0.8 ? 1 : 0,
    is_hidden: Math.random() > 0.95 ? 1 : 0,
    has_gps: Math.random() > 0.3 ? 1 : 0,
    has_face: Math.random() > 0.4 ? 1 : 0,
  };
}

// Legacy test data for backward compatibility with existing scenarios
const ONE_MB_TEXT = 'x'.repeat(MB);

// ANSI colors for output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
};

/**
 * Utility functions
 */

function cleanup() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / MB).toFixed(2)} MB`;
}

function getFileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch (err) {
    return 0;
  }
}

function getFileSizes() {
  return {
    db: getFileSize(DB_PATH),
    wal: getFileSize(WAL_PATH),
    shm: getFileSize(SHM_PATH),
    total: getFileSize(DB_PATH) + getFileSize(WAL_PATH) + getFileSize(SHM_PATH),
  };
}

function printFileSizes(label, sizes) {
  const dbStr = formatBytes(sizes.db).padStart(12);
  const walStr = formatBytes(sizes.wal).padStart(12);
  const totalStr = formatBytes(sizes.total).padStart(12);

  console.log(
    `  ${label.padEnd(50)} ` +
      `${colors.cyan}DB: ${dbStr}${colors.reset}  ` +
      `${colors.yellow}WAL: ${walStr}${colors.reset}  ` +
      `${colors.bright}Total: ${totalStr}${colors.reset}`
  );

  return sizes;
}

function measure(label) {
  return printFileSizes(label, getFileSizes());
}

function getCheckpointInfo(db) {
  try {
    // In better-sqlite3, checkpoint returns [busy, log, checkpointed]
    const result = db.pragma('wal_checkpoint(passive)', { simple: true });
    return result;
  } catch (err) {
    return { error: err.message };
  }
}

function printScenarioHeader(number, title) {
  console.log(
    `\n${colors.bright}${colors.blue}${'='.repeat(80)}${colors.reset}`
  );
  console.log(`${colors.bright}Scenario ${number}: ${title}${colors.reset}`);
  console.log(`${colors.blue}${'='.repeat(80)}${colors.reset}\n`);
}

function printResult(expected, actual, tolerance = 0.1) {
  const diff = Math.abs(actual - expected);
  const percentDiff = expected > 0 ? (diff / expected) * 100 : 0;
  const match = percentDiff <= tolerance * 100;

  const status = match
    ? `${colors.green}✓ VALIDATED${colors.reset}`
    : `${colors.red}✗ DIFFERS${colors.reset}`;

  console.log(
    `  ${status} Expected: ${formatBytes(expected)}, ` +
      `Actual: ${formatBytes(actual)}, ` +
      `Diff: ${percentDiff.toFixed(1)}%`
  );

  return match;
}

/**
 * Database setup
 */

// Legacy setup for existing tests (simple schema)
function setupDatabaseLegacy(disableAutoCheckpoint = false) {
  cleanup();

  const db = new Database(DB_PATH);

  // Enable WAL mode
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');

  if (disableAutoCheckpoint) {
    db.pragma('wal_autocheckpoint = 0'); // Disable auto-checkpoint
    console.log(`  ${colors.dim}Auto-checkpoint: DISABLED${colors.reset}`);
  } else {
    // Default is 1000 pages
    const threshold = db.pragma('wal_autocheckpoint', { simple: true });
    console.log(
      `  ${colors.dim}Auto-checkpoint threshold: ${threshold} pages (~${(threshold * PAGE_SIZE / MB).toFixed(1)}MB)${colors.reset}`
    );
  }

  // Create simple table (legacy)
  db.exec(`
    CREATE TABLE test_data (
      id INTEGER PRIMARY KEY,
      data TEXT
    )
  `);

  measure('Initial state (empty database)');

  return db;
}

// New setup with realistic multi-column schema
function setupDatabase(disableAutoCheckpoint = false) {
  cleanup();

  const db = new Database(DB_PATH);

  // Enable WAL mode
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');

  if (disableAutoCheckpoint) {
    db.pragma('wal_autocheckpoint = 0'); // Disable auto-checkpoint
    console.log(`  ${colors.dim}Auto-checkpoint: DISABLED${colors.reset}`);
  } else {
    // Default is 1000 pages
    const threshold = db.pragma('wal_autocheckpoint', { simple: true });
    console.log(
      `  ${colors.dim}Auto-checkpoint threshold: ${threshold} pages (~${(threshold * PAGE_SIZE / MB).toFixed(1)}MB)${colors.reset}`
    );
  }

  // Create table with realistic schema
  db.exec(`
    CREATE TABLE test_data (
      id INTEGER PRIMARY KEY AUTOINCREMENT,

      -- IDs and counters
      asset_id INTEGER,
      file_id INTEGER,
      folder_id INTEGER,

      -- Timestamps
      captured_at INTEGER,
      imported_at INTEGER,
      modified_at INTEGER,

      -- Dimensions and sizes
      width INTEGER,
      height INTEGER,
      file_size_bytes INTEGER,

      -- Floats - GPS, ratings, camera settings
      latitude REAL,
      longitude REAL,
      rating REAL,
      exposure_time REAL,
      f_number REAL,
      iso_speed INTEGER,
      focal_length REAL,

      -- Variable-length strings (fragmentation happens here)
      file_path TEXT,
      original_path TEXT,
      description TEXT,
      metadata_json TEXT,
      tags_json TEXT,

      -- Medium strings
      camera_make TEXT,
      camera_model TEXT,
      lens_model TEXT,
      software TEXT,

      -- Small strings
      mime_type TEXT,
      orientation TEXT,

      -- Boolean flags
      is_favorite INTEGER,
      is_hidden INTEGER,
      has_gps INTEGER,
      has_face INTEGER
    )
  `);

  measure('Initial state (empty database)');

  return db;
}

/**
 * Test Scenarios
 */

function scenario0to3_LargeTransactions() {
  printScenarioHeader('0-3', 'Large Transaction Behavior');

  console.log(
    `${colors.cyan}Test: Single 100MB write transaction (auto-checkpoint enabled)${colors.reset}`
  );
  let db = setupDatabaseLegacy(false); // Auto-checkpoint ENABLED

  const before = measure('Before inserting 100 rows × 1MB each');

  // Insert 100 rows of 1MB each in a single transaction
  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });

  insertMany(100);

  const after = measure('After insert (before explicit checkpoint)');

  console.log(
    `\n  ${colors.dim}Article claims: WAL should grow to ~100MB during insert${colors.reset}`
  );
  printResult(100 * MB, after.wal, 0.15);

  // Check if auto-checkpoint already happened
  if (after.wal < 10 * MB) {
    console.log(
      `  ${colors.yellow}⚠ Note: Auto-checkpoint may have already occurred${colors.reset}`
    );
  }

  db.close();

  // Test: Multiple small commits
  console.log(
    `\n${colors.cyan}Test: Multiple small commits (1MB each, auto-checkpoint enabled)${colors.reset}`
  );
  db = setupDatabaseLegacy(false); // Auto-checkpoint ENABLED

  measure('Before inserting 100 rows with individual commits');

  const insertSingle = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  let maxWalSize = 0;

  for (let i = 0; i < 100; i++) {
    insertSingle.run(ONE_MB_TEXT);

    const currentWal = getFileSize(WAL_PATH);
    maxWalSize = Math.max(maxWalSize, currentWal);

    if (i === 10) {
      measure(`After 10 small commits`);
    }
  }

  const afterSmallCommits = measure('After 100 small commits');

  console.log(
    `  ${colors.magenta}Peak WAL size observed: ${formatBytes(maxWalSize)}${colors.reset}`
  );
  console.log(
    `\n  ${colors.dim}Article claims: WAL plateaus around 4MB with small commits (auto-checkpoint)${colors.reset}`
  );

  // Check final WAL size OR peak WAL size
  const walToCheck =
    afterSmallCommits.wal > 1 * MB ? afterSmallCommits.wal : maxWalSize;
  printResult(4 * MB, walToCheck, 0.3);

  db.close();

  // Test: Large delete
  console.log(
    `\n${colors.cyan}Test: Large delete operation (with auto-checkpoint disabled)${colors.reset}`
  );

  // Start fresh with data already committed to main DB
  db = setupDatabaseLegacy(false);

  // Insert data
  const insertManyDelete = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      db.prepare('INSERT INTO test_data (data) VALUES (?)').run(ONE_MB_TEXT);
    }
  });
  insertManyDelete(100);

  // Checkpoint to get everything into main DB
  console.log(`  ${colors.dim}Checkpointing to move data to main DB...${colors.reset}`);
  db.pragma('wal_checkpoint(truncate)');

  const beforeDelete = measure('Before delete (data in main DB, WAL empty)');

  if (beforeDelete.wal > 1 * MB) {
    console.log(`  ${colors.yellow}⚠ Warning: WAL not empty before delete test${colors.reset}`);
  }

  // Now disable auto-checkpoint for the delete
  db.pragma('wal_autocheckpoint = 0');
  console.log(`  ${colors.dim}Auto-checkpoint now DISABLED for delete test${colors.reset}`);

  // Do the large delete
  db.prepare('DELETE FROM test_data').run();

  const afterDelete = measure('After deleting all rows');

  console.log(
    `\n  ${colors.dim}Article claims: Large delete causes WAL to balloon to ~100MB${colors.reset}`
  );
  printResult(100 * MB, afterDelete.wal, 0.2);

  db.close();
}

function scenario2_WalCheckpointTruncate() {
  printScenarioHeader('2', 'WAL Checkpoint Truncation');

  // Reuse the database from previous test (has large WAL)
  const db = new Database(DB_PATH);

  const before = measure('Before wal_checkpoint(truncate)');

  if (before.wal < 1 * MB) {
    console.log(
      `  ${colors.yellow}⚠ Note: WAL is small (${formatBytes(before.wal)}), creating large WAL first...${colors.reset}`
    );

    // Create a large WAL
    db.pragma('wal_autocheckpoint = 0');
    const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
    for (let i = 0; i < 50; i++) {
      insert.run(ONE_MB_TEXT);
    }

    measure('After creating large WAL');
  }

  db.pragma('wal_checkpoint(truncate)');

  const after = measure('After wal_checkpoint(truncate)');

  console.log(
    `\n  ${colors.dim}Article claims: TRUNCATE should reduce WAL to 0MB${colors.reset}`
  );
  printResult(0, after.wal, 1.0);

  db.close();
}

function scenario20to21_VacuumEmptyDatabase() {
  printScenarioHeader('20-21', 'VACUUM on Empty Database');

  // Start with a large database file
  let db = setupDatabaseLegacy(false);

  // Insert and checkpoint to create large DB file
  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });
  insertMany(100);
  db.pragma('wal_checkpoint(truncate)');

  // Now delete everything
  db.prepare('DELETE FROM test_data').run();
  db.pragma('wal_checkpoint(truncate)');

  const before = measure('Before VACUUM (empty database, large file)');

  console.log(`\n  ${colors.cyan}Running VACUUM...${colors.reset}`);
  db.exec('VACUUM');

  const afterVacuum = measure('After VACUUM (before checkpoint)');

  console.log(
    `\n  ${colors.dim}Article claims: VACUUM doesn't immediately shrink DB file${colors.reset}`
  );
  console.log(
    `  ${colors.dim}DB file should remain large, changes go to WAL${colors.reset}`
  );

  if (afterVacuum.wal > 10 * MB) {
    console.log(
      `  ${colors.green}✓ VALIDATED${colors.reset} VACUUM wrote to WAL: ${formatBytes(afterVacuum.wal)}`
    );
  } else {
    console.log(
      `  ${colors.red}✗ DIFFERS${colors.reset} WAL unexpectedly small: ${formatBytes(afterVacuum.wal)}`
    );
  }

  console.log(
    `\n  ${colors.cyan}Running wal_checkpoint(passive)...${colors.reset}`
  );
  db.pragma('wal_checkpoint(passive)');

  const afterCheckpoint = measure('After wal_checkpoint(passive)');

  console.log(
    `\n  ${colors.dim}Article claims: Checkpoint should shrink DB to near 0MB${colors.reset}`
  );
  printResult(0, afterCheckpoint.db, 1.0); // Very lenient - "near 0"

  db.close();
}

function scenario11_VacuumFullDatabase() {
  printScenarioHeader('11', 'VACUUM on Full Database');

  console.log(
    `${colors.cyan}Setting up: Inserting 100 rows × 1MB each${colors.reset}`
  );
  const db = setupDatabaseLegacy(false);

  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });

  insertMany(100);

  // Checkpoint to get data into main DB
  db.pragma('wal_checkpoint(truncate)');

  const before = measure('Before VACUUM (full 100MB database)');

  // Disable auto-checkpoint to see WAL growth
  db.pragma('wal_autocheckpoint = 0');
  console.log(`  ${colors.dim}Auto-checkpoint DISABLED${colors.reset}`);

  console.log(`\n  ${colors.cyan}Running VACUUM...${colors.reset}`);
  console.log(
    `  ${colors.dim}Article claims: VACUUM writes to WAL (not main DB)${colors.reset}`
  );

  db.exec('VACUUM');

  const afterVacuum = measure('After VACUUM');

  console.log(
    `\n  ${colors.dim}Expecting WAL to contain VACUUM changes (~100MB)${colors.reset}`
  );
  printResult(100 * MB, afterVacuum.wal, 0.15);

  db.pragma('wal_checkpoint(truncate)');

  const afterCheckpoint = measure('After checkpoint');

  console.log(
    `  ${colors.dim}After checkpoint, changes applied to main DB${colors.reset}`
  );

  db.close();
}

function scenario30to35_EntireIncrementalVacuum() {
  printScenarioHeader('30-35', 'Entire Incremental VACUUM');

  console.log(
    `${colors.cyan}Setting up: Create database with auto_vacuum=INCREMENTAL${colors.reset}`
  );

  cleanup();
  const db = new Database(DB_PATH);

  // Set up incremental vacuum mode BEFORE creating tables
  db.pragma('journal_mode = WAL');
  db.pragma('auto_vacuum = INCREMENTAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('wal_autocheckpoint = 0'); // DISABLE auto-checkpoint

  console.log(`  ${colors.dim}Auto-checkpoint: DISABLED${colors.reset}`);

  db.exec(`
    CREATE TABLE test_data (
      id INTEGER PRIMARY KEY,
      data TEXT
    )
  `);

  // Insert data
  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });

  insertMany(100);
  db.pragma('wal_checkpoint(truncate)');

  measure('After inserting 100 rows and checkpoint');

  // Test with 50 rows delete (mid-range example)
  console.log(
    `\n${colors.cyan}Test: Delete 50 rows and incremental_vacuum(0)${colors.reset}`
  );

  db.prepare('DELETE FROM test_data WHERE id <= 50').run();

  const afterDelete = measure('After delete');

  // Get freelist count
  const freelistCountBefore = db.pragma('freelist_count', { simple: true });
  console.log(`  Freelist pages before vacuum: ${freelistCountBefore}`);

  db.pragma('incremental_vacuum(0)');

  const afterVacuum = measure('After incremental_vacuum(0)');

  const freelistCountAfter = db.pragma('freelist_count', { simple: true });
  console.log(`  Freelist pages after vacuum: ${freelistCountAfter}`);

  console.log(
    `  ${colors.dim}Article: WAL grows as freed pages are moved${colors.reset}`
  );

  const walGrowth = afterVacuum.wal - afterDelete.wal;
  console.log(`  WAL growth during vacuum: ${formatBytes(walGrowth)}`);

  db.pragma('wal_checkpoint(truncate)');

  measure('After checkpoint');

  db.close();
}

function scenario40to45_GranularIncrementalVacuum() {
  printScenarioHeader('40-45', 'Granular Incremental VACUUM');

  console.log(
    `${colors.cyan}Setting up: Create database with auto_vacuum=INCREMENTAL${colors.reset}`
  );

  cleanup();
  const db = new Database(DB_PATH);

  db.pragma('journal_mode = WAL');
  db.pragma('auto_vacuum = INCREMENTAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('wal_autocheckpoint = 0'); // DISABLE

  console.log(`  ${colors.dim}Auto-checkpoint: DISABLED${colors.reset}`);

  db.exec(`
    CREATE TABLE test_data (
      id INTEGER PRIMARY KEY,
      data TEXT
    )
  `);

  // Insert data
  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });

  insertMany(100);
  db.pragma('wal_checkpoint(truncate)');

  measure('Initial state with 100 rows');

  // Delete 50 rows
  db.prepare('DELETE FROM test_data WHERE id <= 50').run();
  db.pragma('wal_checkpoint(truncate)'); // Clear WAL after delete

  const afterDelete = measure('After deleting 50 rows and checkpoint');

  const freelistCount = db.pragma('freelist_count', { simple: true });
  console.log(`  Freelist pages: ${freelistCount}`);

  // Test with page count 520 (as in article)
  console.log(`\n${colors.cyan}Test: incremental_vacuum(520)${colors.reset}`);

  db.pragma('incremental_vacuum(520)');

  const after520 = measure('After incremental_vacuum(520)');

  const walGrowth = after520.wal - afterDelete.wal;
  console.log(`  WAL growth: ${formatBytes(walGrowth)}`);

  const freelistAfter = db.pragma('freelist_count', { simple: true });
  console.log(`  Freelist pages after: ${freelistAfter}`);
  console.log(`  Pages freed: ${freelistCount - freelistAfter}`);

  console.log(
    `\n  ${colors.dim}Article: Granular vacuum keeps WAL growth controlled${colors.reset}`
  );

  db.close();
}

function scenario60to66_WalPageComparison() {
  printScenarioHeader('60-66', 'WAL Page Write Comparison');

  console.log(
    `${colors.cyan}Comparing WAL growth for different incremental_vacuum arguments${colors.reset}`
  );
  console.log(`${colors.dim}Article findings:${colors.reset}`);
  console.log(`${colors.dim}  - incremental_vacuum(595): 998 WAL pages${colors.reset}`);
  console.log(`${colors.dim}  - incremental_vacuum(596): 1004 WAL pages${colors.reset}`);
  console.log(`${colors.dim}  - incremental_vacuum(0): 3235 WAL pages${colors.reset}`);

  const testCases = [595, 596, 0];
  const results = [];

  for (const pages of testCases) {
    cleanup();
    const db = new Database(DB_PATH);

    db.pragma('journal_mode = WAL');
    db.pragma('auto_vacuum = INCREMENTAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('wal_autocheckpoint = 0'); // CRITICAL: Disable auto-checkpoint

    db.exec(`CREATE TABLE test_data (id INTEGER PRIMARY KEY, data TEXT)`);

    // Insert data
    const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
    const insertMany = db.transaction((rows) => {
      for (let i = 0; i < rows; i++) {
        insert.run(ONE_MB_TEXT);
      }
    });

    insertMany(100);
    db.pragma('wal_checkpoint(truncate)');

    // Delete rows
    db.prepare('DELETE FROM test_data WHERE id <= 50').run();
    db.pragma('wal_checkpoint(truncate)'); // Clear WAL to measure vacuum writes

    const beforeVacuum = getFileSizes();

    // Run incremental vacuum
    db.pragma(`incremental_vacuum(${pages})`);

    const afterVacuum = getFileSizes();

    const walGrowth = afterVacuum.wal - beforeVacuum.wal;
    const walPages = Math.round(walGrowth / PAGE_SIZE);

    console.log(
      `\n  incremental_vacuum(${pages === 0 ? '0 [entire]' : pages}):`
    );
    console.log(`    WAL growth: ${formatBytes(walGrowth)} (~${walPages} pages)`);

    results.push({ pages, walPages, walGrowth });

    db.close();
  }

  console.log(`\n${colors.yellow}Comparison:${colors.reset}`);
  for (const result of results) {
    console.log(
      `  ${result.pages === 0 ? 'Entire' : result.pages}: ${result.walPages} WAL pages (${formatBytes(result.walGrowth)})`
    );
  }

  console.log(
    `\n  ${colors.dim}Article observation: Granular vacuum writes fewer WAL pages than entire${colors.reset}`
  );

  const entireResult = results.find((r) => r.pages === 0);
  const granular595 = results.find((r) => r.pages === 595);
  const granular596 = results.find((r) => r.pages === 596);

  if (entireResult.walPages > 0) {
    if (
      entireResult.walPages > granular595.walPages &&
      entireResult.walPages > granular596.walPages
    ) {
      console.log(
        `  ${colors.green}✓ VALIDATED${colors.reset} Entire vacuum writes more pages than granular`
      );
    } else {
      console.log(
        `  ${colors.yellow}⚠ PARTIAL${colors.reset} Pattern differs from article`
      );
    }
  } else {
    console.log(
      `  ${colors.red}✗ DIFFERS${colors.reset} No WAL growth observed (check auto-checkpoint)`
    );
  }
}

/**
 * UPDATE-based fragmentation test
 */

function scenarioUpdate_FragmentationFromUpdates() {
  printScenarioHeader('UPDATE', 'Fragmentation from Variable-Length UPDATEs');

  console.log(
    `${colors.cyan}Test: UPDATE-based fragmentation (realistic multi-column data)${colors.reset}`
  );
  console.log(
    `  ${colors.dim}Demonstrates that UPDATEs (not just DELETEs) require VACUUM${colors.reset}`
  );
  console.log(
    `  ${colors.dim}Using 30+ columns with integers, floats, and variable-length strings${colors.reset}`
  );

  const db = setupDatabase(false);

  // Prepare insert statement for all columns
  const insert = db.prepare(`
    INSERT INTO test_data (
      asset_id, file_id, folder_id,
      captured_at, imported_at, modified_at,
      width, height, file_size_bytes,
      latitude, longitude, rating, exposure_time, f_number, iso_speed, focal_length,
      file_path, original_path, description, metadata_json, tags_json,
      camera_make, camera_model, lens_model, software,
      mime_type, orientation,
      is_favorite, is_hidden, has_gps, has_face
    ) VALUES (
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?,
      ?, ?, ?, ?
    )
  `);

  const insertMany = db.transaction((count, targetSizePerRow) => {
    for (let i = 0; i < count; i++) {
      const data = generateRowData(targetSizePerRow);
      insert.run(
        data.asset_id, data.file_id, data.folder_id,
        data.captured_at, data.imported_at, data.modified_at,
        data.width, data.height, data.file_size_bytes,
        data.latitude, data.longitude, data.rating, data.exposure_time,
        data.f_number, data.iso_speed, data.focal_length,
        data.file_path, data.original_path, data.description,
        data.metadata_json, data.tags_json,
        data.camera_make, data.camera_model, data.lens_model, data.software,
        data.mime_type, data.orientation,
        data.is_favorite, data.is_hidden, data.has_gps, data.has_face
      );
    }
  });

  console.log(`\n${colors.cyan}Step 1: Insert 100 rows @ 500KB each (realistic schema)${colors.reset}`);
  insertMany(100, MB / 2); // 500KB per row
  db.pragma('wal_checkpoint(truncate)');

  const afterInsert = measure('After insert: 100 rows × 500KB = 50MB');

  // UPDATE to larger size (causes row relocation)
  console.log(
    `\n${colors.cyan}Step 2: UPDATE all rows to 1MB each (grow variable-length fields)${colors.reset}`
  );
  const updateToLarge = db.prepare(`
    UPDATE test_data SET
      description = ?,
      metadata_json = ?,
      tags_json = ?
  `);
  const largeFieldSize = Math.floor((MB - 200) / 3);
  db.transaction(() => {
    for (let i = 0; i < 100; i++) {
      updateToLarge.run(
        generateString(largeFieldSize),
        generateString(largeFieldSize),
        generateString(largeFieldSize)
      );
    }
  })();
  db.pragma('wal_checkpoint(truncate)');

  const afterGrow = measure('After UPDATE to 1MB: DB grows to ~100MB');

  // UPDATE back to smaller size (leaves free space)
  console.log(
    `\n${colors.cyan}Step 3: UPDATE all rows back to 500KB (shrink fields → fragmentation)${colors.reset}`
  );
  const updateToSmall = db.prepare(`
    UPDATE test_data SET
      description = ?,
      metadata_json = ?,
      tags_json = ?
  `);
  const smallFieldSize = Math.floor((MB / 2 - 200) / 3);
  db.transaction(() => {
    for (let i = 0; i < 100; i++) {
      updateToSmall.run(
        generateString(smallFieldSize),
        generateString(smallFieldSize),
        generateString(smallFieldSize)
      );
    }
  })();
  db.pragma('wal_checkpoint(truncate)');

  const afterShrink = measure(
    'After UPDATE to 500KB: DB stays large (fragmented)'
  );

  console.log(
    `\n  ${colors.dim}Database is now fragmented: 50MB of data in ${formatBytes(afterShrink.db)} file${colors.reset}`
  );

  // Check freelist to confirm fragmentation
  const freelistCount = db.pragma('freelist_count', { simple: true });
  const freelistMB = (freelistCount * PAGE_SIZE) / MB;
  console.log(
    `  ${colors.dim}Freelist pages: ${freelistCount} (~${freelistMB.toFixed(1)}MB free space)${colors.reset}`
  );

  if (afterShrink.db > afterInsert.db * 1.3) {
    console.log(
      `  ${colors.green}✓ VALIDATED${colors.reset} UPDATEs caused significant fragmentation`
    );
  } else {
    console.log(
      `  ${colors.yellow}⚠ UNEXPECTED${colors.reset} Less fragmentation than expected`
    );
  }

  // Now VACUUM to reclaim space
  console.log(
    `\n${colors.cyan}Step 4: VACUUM to reclaim fragmented space${colors.reset}`
  );
  db.pragma('wal_autocheckpoint = 0');
  console.log(`  ${colors.dim}Auto-checkpoint DISABLED${colors.reset}`);

  db.exec('VACUUM');

  const afterVacuum = measure(
    'After VACUUM: Changes in WAL, DB file unchanged'
  );

  console.log(
    `\n  ${colors.dim}Key finding: VACUUM writes to WAL (not main DB)${colors.reset}`
  );

  if (afterVacuum.wal > 20 * MB) {
    console.log(
      `  ${colors.green}✓ VALIDATED${colors.reset} VACUUM wrote to WAL: ${formatBytes(afterVacuum.wal)}`
    );
  } else {
    console.log(
      `  ${colors.yellow}⚠ UNEXPECTED${colors.reset} WAL smaller than expected: ${formatBytes(afterVacuum.wal)}`
    );
  }

  if (afterVacuum.db > afterInsert.db * 1.3) {
    console.log(
      `  ${colors.green}✓ VALIDATED${colors.reset} Main DB file unchanged (still ${formatBytes(afterVacuum.db)})`
    );
  }

  // Checkpoint to actually apply the changes
  console.log(
    `\n${colors.cyan}Step 5: Checkpoint to apply VACUUM changes${colors.reset}`
  );
  db.pragma('wal_checkpoint(truncate)');

  const afterCheckpoint = measure('After checkpoint: DB finally shrinks');

  console.log(
    `\n  ${colors.dim}After checkpoint, DB is compacted${colors.reset}`
  );
  printResult(afterInsert.db, afterCheckpoint.db, 0.15);

  const reclaimed = afterShrink.db - afterCheckpoint.db;
  const percentReclaimed = ((reclaimed / afterShrink.db) * 100).toFixed(1);

  console.log(`\n${colors.green}Summary:${colors.reset}`);
  console.log(`  Initial size (50MB data):     ${formatBytes(afterInsert.db)}`);
  console.log(
    `  After grow/shrink (fragmented): ${formatBytes(afterShrink.db)}`
  );
  console.log(
    `  After VACUUM+checkpoint:        ${formatBytes(afterCheckpoint.db)}`
  );
  console.log(
    `  Space reclaimed:                ${formatBytes(reclaimed)} (${percentReclaimed}%)`
  );

  db.close();
}

/**
 * Test: Does journal_size_limit prevent WAL growth during VACUUM?
 */

function testJournalSizeLimit() {
  printScenarioHeader('SIZE-LIMIT', 'VACUUM with journal_size_limit');

  console.log(
    `${colors.cyan}Question: Does journal_size_limit prevent large WAL during VACUUM?${colors.reset}`
  );
  console.log(
    `  ${colors.dim}Testing VACUUM with journal_size_limit = 10 MB${colors.reset}`
  );

  const db = setupDatabaseLegacy(false); // Auto-checkpoint ENABLED

  // Set a small journal size limit
  const limit = 10 * MB;
  db.pragma(`journal_size_limit = ${limit}`);
  console.log(`  ${colors.dim}Set journal_size_limit to ${formatBytes(limit)}${colors.reset}`);

  // Create fragmentation with DELETEs
  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });

  console.log(`\n${colors.cyan}Setup: Create fragmented database${colors.reset}`);
  insertMany(100);
  db.pragma('wal_checkpoint(truncate)');
  const afterInsert = measure('After inserting 100 rows and checkpoint');

  // Delete half the rows
  db.prepare('DELETE FROM test_data WHERE id <= 50').run();
  db.pragma('wal_checkpoint(truncate)');
  const afterDelete = measure('After deleting 50 rows and checkpoint');

  console.log(
    `\n  ${colors.dim}Database is fragmented: ${formatBytes(afterDelete.db)} (50 rows deleted)${colors.reset}`
  );
  console.log(
    `  ${colors.dim}Expected WAL after VACUUM: ~50 MB (entire rebuilt database)${colors.reset}`
  );
  console.log(
    `  ${colors.dim}journal_size_limit: ${formatBytes(limit)} (should prevent WAL > 10 MB?)${colors.reset}`
  );

  // Now VACUUM with journal_size_limit set
  console.log(
    `\n${colors.cyan}Test: VACUUM with journal_size_limit = 10 MB${colors.reset}`
  );

  const beforeVacuum = measure('Before VACUUM');

  try {
    db.exec('VACUUM');
    const afterVacuum = measure('After VACUUM');

    // Check if WAL respected the limit
    console.log(`\n${colors.yellow}Analysis:${colors.reset}`);

    if (afterVacuum.wal > limit) {
      const overage = afterVacuum.wal - limit;
      const overagePercent = ((afterVacuum.wal / limit - 1) * 100).toFixed(0);
      console.log(
        `  ${colors.red}✗ WAL EXCEEDED LIMIT${colors.reset} WAL = ${formatBytes(afterVacuum.wal)} (${overagePercent}% over limit)`
      );
      console.log(
        `  ${colors.red}journal_size_limit does NOT prevent WAL growth during VACUUM${colors.reset}`
      );
    } else {
      console.log(
        `  ${colors.green}✓ WAL RESPECTED LIMIT${colors.reset} WAL = ${formatBytes(afterVacuum.wal)}`
      );
      console.log(
        `  ${colors.green}journal_size_limit DID prevent WAL growth${colors.reset}`
      );
    }

    console.log(`\n${colors.bright}Summary:${colors.reset}`);
    console.log(`  journal_size_limit:   ${formatBytes(limit)}`);
    console.log(`  WAL after VACUUM:     ${formatBytes(afterVacuum.wal)}`);
    console.log(`  Limit enforced:       ${afterVacuum.wal <= limit ? 'YES' : 'NO'}`);

  } catch (error) {
    console.log(`\n${colors.red}ERROR during VACUUM:${colors.reset} ${error.message}`);
    console.log(`  ${colors.yellow}journal_size_limit may have caused VACUUM to fail${colors.reset}`);
  }

  db.close();
}

/**
 * Test: Does auto-checkpoint save us?
 */

function testAutoCheckpointBehavior() {
  printScenarioHeader('AUTO-CP', 'VACUUM with Auto-Checkpoint Enabled');

  console.log(
    `${colors.cyan}Critical question: Do we NEED to disable auto-checkpoint?${colors.reset}`
  );
  console.log(
    `  ${colors.dim}Testing VACUUM with default auto-checkpoint (1000 pages ≈ 3.9MB)${colors.reset}`
  );

  const db = setupDatabaseLegacy(false); // Auto-checkpoint ENABLED (default 1000 pages)

  // Create fragmentation with DELETEs
  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });

  console.log(`\n${colors.cyan}Setup: Create fragmented database${colors.reset}`);
  insertMany(100);
  db.pragma('wal_checkpoint(truncate)');
  const afterInsert = measure('After inserting 100 rows and checkpoint');

  // Delete half the rows
  db.prepare('DELETE FROM test_data WHERE id <= 50').run();
  db.pragma('wal_checkpoint(truncate)');
  const afterDelete = measure('After deleting 50 rows and checkpoint');

  console.log(
    `\n  ${colors.dim}Database is fragmented: ${formatBytes(afterDelete.db)} (50 rows deleted)${colors.reset}`
  );

  // Now VACUUM with auto-checkpoint ENABLED
  console.log(
    `\n${colors.cyan}Test: VACUUM with auto-checkpoint enabled (no manual disable)${colors.reset}`
  );
  console.log(
    `  ${colors.dim}If auto-checkpoint works, DB should shrink automatically${colors.reset}`
  );

  const beforeVacuum = measure('Before VACUUM');

  db.exec('VACUUM');

  // Wait a moment for any async checkpoint to complete
  // (though better-sqlite3 is synchronous, so this shouldn't be necessary)
  const afterVacuum = measure('Immediately after VACUUM');

  // Check WAL size
  console.log(`\n${colors.yellow}Analysis:${colors.reset}`);

  if (afterVacuum.wal > 20 * MB) {
    console.log(
      `  ${colors.red}✗ LARGE WAL${colors.reset} WAL = ${formatBytes(afterVacuum.wal)}`
    );
    console.log(
      `  ${colors.dim}Auto-checkpoint did NOT prevent large WAL growth${colors.reset}`
    );
  } else if (afterVacuum.wal > 1 * MB) {
    console.log(
      `  ${colors.yellow}⚠ MEDIUM WAL${colors.reset} WAL = ${formatBytes(afterVacuum.wal)}`
    );
    console.log(
      `  ${colors.dim}Auto-checkpoint may have partially triggered${colors.reset}`
    );
  } else {
    console.log(
      `  ${colors.green}✓ SMALL WAL${colors.reset} WAL = ${formatBytes(afterVacuum.wal)}`
    );
    console.log(
      `  ${colors.dim}Auto-checkpoint appears to have worked${colors.reset}`
    );
  }

  // Check if DB actually shrunk
  const expectedSize = afterInsert.db * 0.5; // Should be ~50MB
  const shrinkThreshold = afterInsert.db * 0.6; // Allow 60% as "shrunk"

  if (afterVacuum.db < shrinkThreshold) {
    console.log(
      `  ${colors.green}✓ DB SHRUNK${colors.reset} ${formatBytes(beforeVacuum.db)} → ${formatBytes(afterVacuum.db)}`
    );
    console.log(
      `  ${colors.green}ANSWER: Auto-checkpoint WORKS! No manual checkpoint needed.${colors.reset}`
    );
  } else {
    console.log(
      `  ${colors.red}✗ DB DID NOT SHRINK${colors.reset} ${formatBytes(beforeVacuum.db)} → ${formatBytes(afterVacuum.db)}`
    );
    console.log(
      `  ${colors.red}ANSWER: Auto-checkpoint FAILED. Manual checkpoint required.${colors.reset}`
    );

    // Try manual checkpoint to confirm
    console.log(
      `\n${colors.cyan}Applying manual TRUNCATE checkpoint...${colors.reset}`
    );
    db.pragma('wal_checkpoint(truncate)');
    const afterManual = measure('After manual checkpoint');

    if (afterManual.db < shrinkThreshold) {
      console.log(
        `  ${colors.green}✓ CONFIRMED${colors.reset} Manual checkpoint shrunk DB to ${formatBytes(afterManual.db)}`
      );
      console.log(
        `  ${colors.yellow}Recommendation: Always checkpoint(TRUNCATE) after VACUUM${colors.reset}`
      );
    }
  }

  console.log(`\n${colors.bright}Summary:${colors.reset}`);
  console.log(`  Before VACUUM:        ${formatBytes(beforeVacuum.db)}`);
  console.log(`  After VACUUM:         ${formatBytes(afterVacuum.db)}`);
  console.log(`  WAL after VACUUM:     ${formatBytes(afterVacuum.wal)}`);

  const autoWorked = afterVacuum.db < shrinkThreshold;
  console.log(
    `  ${autoWorked ? colors.green : colors.red}Auto-checkpoint ${autoWorked ? 'WORKS' : 'DOES NOT WORK'}${colors.reset}`
  );

  db.close();
}

/**
 * Comprehensive maintenance sequence test
 */

function testMaintenanceSequence() {
  printScenarioHeader('BONUS', 'Optimal Maintenance Sequence');

  console.log(
    `${colors.cyan}Testing the optimal order: Checkpoint → VACUUM → Checkpoint → Optimize${colors.reset}`
  );

  // Setup database with data
  const db = setupDatabaseLegacy(false);

  const insert = db.prepare('INSERT INTO test_data (data) VALUES (?)');
  const insertMany = db.transaction((rows) => {
    for (let i = 0; i < rows; i++) {
      insert.run(ONE_MB_TEXT);
    }
  });

  insertMany(100);
  db.pragma('wal_checkpoint(truncate)');

  const initial = measure('Initial: 100 rows inserted and checkpointed');

  // Delete some data to create fragmentation
  db.prepare('DELETE FROM test_data WHERE id % 2 = 0').run();

  measure('After deleting 50 rows (fragmented)');

  // Step 1: Checkpoint first (optional but recommended)
  console.log(
    `\n${colors.cyan}Step 1: PRAGMA wal_checkpoint(TRUNCATE)${colors.reset}`
  );
  db.pragma('wal_checkpoint(truncate)');
  measure('After initial checkpoint');

  // Disable auto-checkpoint to see VACUUM write to WAL
  db.pragma('wal_autocheckpoint = 0');
  console.log(`  ${colors.dim}Auto-checkpoint DISABLED${colors.reset}`);

  // Step 2: VACUUM
  console.log(`\n${colors.cyan}Step 2: VACUUM${colors.reset}`);
  db.exec('VACUUM');
  const afterVacuum = measure('After VACUUM (changes in WAL)');

  console.log(
    `  ${colors.dim}Note: VACUUM writes changes to WAL, not directly to DB${colors.reset}`
  );

  if (afterVacuum.wal > 10 * MB) {
    console.log(
      `  ${colors.green}✓ VALIDATED${colors.reset} VACUUM wrote to WAL: ${formatBytes(afterVacuum.wal)}`
    );
  }

  // Step 3: Checkpoint again (REQUIRED)
  console.log(
    `\n${colors.cyan}Step 3: PRAGMA wal_checkpoint(TRUNCATE) [REQUIRED]${colors.reset}`
  );
  db.pragma('wal_checkpoint(truncate)');
  const afterCheckpoint = measure(
    'After second checkpoint (DB actually shrinks)'
  );

  console.log(
    `  ${colors.dim}This checkpoint is essential to actually shrink the DB file${colors.reset}`
  );

  // Step 4: Optimize
  console.log(`\n${colors.cyan}Step 4: PRAGMA optimize${colors.reset}`);
  db.pragma('optimize');
  measure('After PRAGMA optimize');

  console.log(`\n${colors.green}Summary:${colors.reset}`);
  console.log(`  Initial DB size: ${formatBytes(initial.db)}`);
  console.log(`  After VACUUM only: ${formatBytes(afterVacuum.db)}`);
  console.log(`  After checkpoint: ${formatBytes(afterCheckpoint.db)}`);

  const savings = initial.db - afterCheckpoint.db;
  const savingsPercent = ((savings / initial.db) * 100).toFixed(1);

  console.log(
    `  Space reclaimed: ${formatBytes(savings)} (${savingsPercent}%)`
  );

  db.close();
}

/**
 * Main execution
 */

function main() {
  console.log(`${colors.bright}${colors.blue}`);
  console.log(
    '╔════════════════════════════════════════════════════════════════════════════════╗'
  );
  console.log(
    '║                   SQLite WAL and VACUUM Test Harness                          ║'
  );
  console.log(
    '║                                                                                ║'
  );
  console.log(
    '║  Validating findings from:                                                     ║'
  );
  console.log(
    '║  https://www.theunterminatedstring.com/sqlite-vacuuming/                      ║'
  );
  console.log(
    '╚════════════════════════════════════════════════════════════════════════════════╝'
  );
  console.log(colors.reset);

  try {
    scenario0to3_LargeTransactions();
    scenario2_WalCheckpointTruncate();
    scenario20to21_VacuumEmptyDatabase();
    scenario11_VacuumFullDatabase();
    scenarioUpdate_FragmentationFromUpdates();
    testAutoCheckpointBehavior(); // Critical: Does auto-checkpoint work?
    testJournalSizeLimit(); // Critical: Does journal_size_limit prevent WAL growth?
    scenario30to35_EntireIncrementalVacuum();
    scenario40to45_GranularIncrementalVacuum();
    scenario60to66_WalPageComparison();
    testMaintenanceSequence();

    console.log(`\n${colors.bright}${colors.green}`);
    console.log(
      '╔════════════════════════════════════════════════════════════════════════════════╗'
    );
    console.log(
      '║                          All Tests Complete!                                   ║'
    );
    console.log(
      '╚════════════════════════════════════════════════════════════════════════════════╝'
    );
    console.log(colors.reset);
  } catch (error) {
    console.error(
      `\n${colors.red}${colors.bright}ERROR:${colors.reset} ${error.message}`
    );
    console.error(error.stack);
    process.exit(1);
  } finally {
    // Cleanup
    console.log(`\n${colors.dim}Cleaning up test files...${colors.reset}`);
    cleanup();
  }
}

// Run if called directly
if (require.main === module) {
  main();
}

module.exports = {
  setupDatabase,
  getFileSizes,
  formatBytes,
  cleanup,
};
