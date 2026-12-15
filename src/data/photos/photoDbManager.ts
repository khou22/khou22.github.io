import path from "path";
import sqlite3 from "sqlite3";
import { Database, open } from "sqlite";
import { PhotoIdType } from "@/utils/cdn/cdnAssets";
import { PhotoTags } from "@/constants/photoTags/photoTags";

const PHOTO_DB_PATH = path.join(
  process.cwd(),
  "src/data/photos/photo_db.sqlite",
);
const SQLITE_BUSY_TIMEOUT_MS = 5000;

let readOnlyDbPromise: Promise<Database> | null = null;
let writeSchemaInitialized = false;

const ensureWriteSchema = async (db: Database): Promise<void> => {
  if (writeSchemaInitialized) return;

  await db.exec(`CREATE TABLE IF NOT EXISTS photo_tags (
    photo_id TEXT NOT NULL,
    tag_name TEXT NOT NULL,
    PRIMARY KEY (photo_id, tag_name)
  );`);

  await db.exec(`CREATE INDEX IF NOT EXISTS idx_photo_tags_tag_name
    ON photo_tags (tag_name, photo_id);`);

  await db.exec(`CREATE TABLE IF NOT EXISTS photo_metadata (
    photo_id TEXT NOT NULL,
    rating INTEGER NOT NULL,
    PRIMARY KEY (photo_id)
  );`);

  writeSchemaInitialized = true;
};

/**
 * Returns a shared, read-only SQLite connection for production/runtime reads.
 * Avoids per-request file descriptor leaks, runtime DDL, and write-mode failures
 * on read-only serverless filesystems.
 */
export const getReadOnlyPhotoDb = async (): Promise<Database> => {
  if (!readOnlyDbPromise) {
    readOnlyDbPromise = open({
      filename: PHOTO_DB_PATH,
      driver: sqlite3.Database,
      mode: sqlite3.OPEN_READONLY,
    })
      .then(async (db) => {
        await db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
        return db;
      })
      .catch((error) => {
        readOnlyDbPromise = null;
        throw error;
      });
  }
  return readOnlyDbPromise;
};

/**
 * Closes the shared read-only SQLite connection (used for graceful shutdown and tests).
 */
export const closeReadOnlyPhotoDb = async (): Promise<void> => {
  if (!readOnlyDbPromise) return;
  const pending = readOnlyDbPromise;
  readOnlyDbPromise = null;
  const db = await pending;
  await db.close();
};

/**
 * Opens a read-write SQLite connection for local dev/admin mutations and scripts.
 * Callers are responsible for closing the returned handle via `await db.close()`.
 */
export const connectToPhotoDb = async (): Promise<Database> => {
  const db = await open({
    filename: PHOTO_DB_PATH,
    driver: sqlite3.Database,
    mode: sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE,
  });

  try {
    await db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    await ensureWriteSchema(db);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
};

type PhotoTagRowType = { photo_id: string; tag_name: string };
type PhotoMetadataRowType = { photo_id: string; rating: number };

export const getMetadataByPhotoID = async (): Promise<
  Partial<Record<PhotoIdType, { tags: PhotoTags[]; rating: number | null }>>
> => {
  const db = await getReadOnlyPhotoDb();
  const tagRows = await db.all<PhotoTagRowType[]>(
    `SELECT photo_id, tag_name FROM photo_tags`,
  );

  const tagsByPhotoID: Partial<
    Record<PhotoIdType, { tags: PhotoTags[]; rating: number | null }>
  > = {};
  tagRows.forEach((row) => {
    const photoID = row.photo_id as PhotoIdType;
    const tag = row.tag_name as PhotoTags;

    if (tagsByPhotoID[photoID]) {
      tagsByPhotoID[photoID]?.tags.push(tag);
    } else {
      tagsByPhotoID[photoID] = {
        tags: [tag],
        rating: null,
      };
    }
  });

  const metadata = await db.all<PhotoMetadataRowType[]>(
    `SELECT photo_id, rating FROM photo_metadata`,
  );
  metadata.forEach((row) => {
    const photoID = row.photo_id as PhotoIdType;
    const rating = row.rating;
    if (tagsByPhotoID[photoID]) {
      tagsByPhotoID[photoID] = {
        tags: tagsByPhotoID[photoID]?.tags ?? [],
        rating: rating,
      };
    }
  });

  return tagsByPhotoID;
};

/**
 * Get the tags for the given photo ID.
 */
export const getTagsForPhotoID = async (
  photoID: PhotoIdType,
): Promise<PhotoTags[]> => {
  const db = await getReadOnlyPhotoDb();
  const rows = await db.all<PhotoTagRowType[]>(
    `SELECT tag_name FROM photo_tags WHERE photo_id = ?`,
    [photoID],
  );
  return rows.map((row) => row.tag_name as PhotoTags);
};

/**
 * Batch-fetch tags for multiple photo IDs in a single query.
 */
export const getTagsForPhotoIDs = async (
  photoIDs: PhotoIdType[],
): Promise<Map<PhotoIdType, PhotoTags[]>> => {
  const uniqueIds = Array.from(new Set(photoIDs));
  const result = new Map<PhotoIdType, PhotoTags[]>();
  if (uniqueIds.length === 0) {
    return result;
  }

  for (const id of uniqueIds) {
    result.set(id, []);
  }

  const db = await getReadOnlyPhotoDb();
  const placeholders = uniqueIds.map(() => "?").join(", ");
  const rows = await db.all<PhotoTagRowType[]>(
    `SELECT photo_id, tag_name FROM photo_tags WHERE photo_id IN (${placeholders})`,
    ...uniqueIds,
  );

  for (const row of rows) {
    const id = row.photo_id as PhotoIdType;
    const existing = result.get(id);
    if (existing) {
      existing.push(row.tag_name as PhotoTags);
    }
  }

  return result;
};

/**
 * Get photo IDs that have the given tag. Sorted in descending order by
 * rating.
 */
export const getPhotosWithTag = async (
  tag: PhotoTags,
): Promise<PhotoIdType[]> => {
  const db = await getReadOnlyPhotoDb();
  const rows = await db.all<{ photo_id: string }[]>(
    `SELECT
  DISTINCT photo_tags.photo_id as photo_id
FROM photo_tags
LEFT OUTER JOIN photo_metadata ON photo_tags.photo_id = photo_metadata.photo_id
WHERE
  photo_tags.tag_name = ?
ORDER BY
  photo_metadata.rating DESC,
  photo_tags.photo_id ASC`,
    [tag],
  );
  const photoIDs = rows.map((row) => row.photo_id as PhotoIdType);
  return photoIDs;
};

/**
 * Get photo IDs that have _all_ the given tags.
 */
export const getPhotosWithTags = async (
  tags: PhotoTags[],
): Promise<PhotoIdType[]> => {
  if (tags.length === 0) {
    return [];
  }

  const db = await getReadOnlyPhotoDb();

  // Get photo IDs that have all the tags.
  const rows = await db.all<{ photo_id: string; tag_count: number }[]>(
    `SELECT
  photo_id,
  COUNT(DISTINCT tag_name) as tag_count
FROM photo_tags
WHERE
  tag_name IN (${tags.map(() => "?").join(", ")})
GROUP BY
  photo_id
HAVING
  COUNT(DISTINCT tag_name) = ?
ORDER BY
  photo_id ASC`,
    ...tags,
    tags.length,
  );

  const photoIDs = rows.map((row) => row.photo_id as PhotoIdType);
  return photoIDs;
};

/**
 * Set the rating for the given photo ID (or clear it when rating is null).
 */
export const setPhotoRating = async (
  photoID: PhotoIdType,
  rating: number | null,
): Promise<void> => {
  const db = await connectToPhotoDb();
  try {
    if (rating === null) {
      await db.run(`DELETE FROM photo_metadata WHERE photo_id = ?`, [photoID]);
    } else {
      await db.run(
        `INSERT OR REPLACE INTO photo_metadata (photo_id, rating) VALUES (?, ?)`,
        [photoID, rating],
      );
    }
  } finally {
    await db.close();
  }
};

/**
 * Execute a rename for a photo ID. Updates the `photo_tags` and `photo_metadata` tables atomically.
 */
export const renamePhotoID = async (
  original: PhotoIdType,
  destination: string,
): Promise<number> => {
  const db = await connectToPhotoDb();
  try {
    await db.exec("BEGIN TRANSACTION");
    // Update the photo_tags table.
    const tx = await db.run(
      `UPDATE photo_tags
SET photo_id = ?
WHERE photo_id = ?`,
      destination,
      original,
    );
    if (tx.changes === undefined) {
      throw new Error("transaction changes are undefined");
    }

    // Update the photo_metadata table.
    const tx2 = await db.run(
      `UPDATE photo_metadata
SET photo_id = ?
WHERE photo_id = ?`,
      destination,
      original,
    );
    if (tx2.changes === undefined) {
      throw new Error("transaction changes are undefined");
    }

    await db.exec("COMMIT");
    return tx.changes;
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await db.close();
  }
};

export const deletePhoto = async (photoID: PhotoIdType): Promise<void> => {
  const db = await connectToPhotoDb();
  try {
    await db.exec("BEGIN TRANSACTION");
    await db.run(`DELETE FROM photo_tags WHERE photo_id = ?`, [photoID]);
    await db.run(`DELETE FROM photo_metadata WHERE photo_id = ?`, [photoID]);
    await db.exec("COMMIT");
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await db.close();
  }
};

/**
 * Get all the photo IDs in the database.
 */
export const getAllPhotoIdsInDb = async (): Promise<Set<PhotoIdType>> => {
  const db = await getReadOnlyPhotoDb();
  const photoIDs = new Set<PhotoIdType>();
  const tagRows = await db.all<{ photo_id: string }[]>(
    `SELECT DISTINCT photo_id FROM photo_tags ORDER BY photo_id ASC`,
  );
  tagRows.forEach((row) => photoIDs.add(row.photo_id as PhotoIdType));

  const metadataRows = await db.all<{ photo_id: string }[]>(
    `SELECT DISTINCT photo_id FROM photo_metadata ORDER BY photo_id ASC`,
  );
  metadataRows.forEach((row) => photoIDs.add(row.photo_id as PhotoIdType));

  return photoIDs;
};

/**
 * Get all the tags in the database.
 */
export const getAllPhotoTagsInDb = async (): Promise<Set<string>> => {
  const db = await getReadOnlyPhotoDb();
  const rows = await db.all<{ tag_name: string }[]>(
    `SELECT DISTINCT tag_name FROM photo_tags ORDER BY tag_name ASC`,
  );
  return new Set(rows.map((row) => row.tag_name));
};
