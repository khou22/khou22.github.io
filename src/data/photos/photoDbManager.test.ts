/**
 * @jest-environment node
 */
import {
  closeReadOnlyPhotoDb,
  getAllPhotoIdsInDb,
  getPhotosWithTags,
  getReadOnlyPhotoDb,
  getTagsForPhotoID,
  getTagsForPhotoIDs,
} from "./photoDbManager";
import { PhotoTags } from "@/constants/photoTags/photoTags";

describe("photoDbManager", () => {
  afterAll(async () => {
    await closeReadOnlyPhotoDb();
  });

  it("reuses a single shared read-only SQLite connection across concurrent reads", async () => {
    const [db1, db2, db3] = await Promise.all([
      getReadOnlyPhotoDb(),
      getReadOnlyPhotoDb(),
      getReadOnlyPhotoDb(),
    ]);

    expect(db1).toBe(db2);
    expect(db2).toBe(db3);
  });

  it("enforces read-only mode on the shared connection", async () => {
    const db = await getReadOnlyPhotoDb();
    await expect(
      db.exec("CREATE TABLE IF NOT EXISTS should_fail (id INTEGER)"),
    ).rejects.toThrow(/readonly/i);
  });

  it("batch-fetches tags for multiple photo IDs matching single-photo lookups", async () => {
    const allIds = Array.from(await getAllPhotoIdsInDb());
    expect(allIds.length).toBeGreaterThan(2);

    const sample = [allIds[0], allIds[1], allIds[0]];
    const batched = await getTagsForPhotoIDs(sample);

    expect(batched.size).toBe(2);
    const single0 = await getTagsForPhotoID(allIds[0]);
    const single1 = await getTagsForPhotoID(allIds[1]);

    expect((batched.get(allIds[0]) ?? []).slice().sort()).toEqual(
      single0.slice().sort(),
    );
    expect((batched.get(allIds[1]) ?? []).slice().sort()).toEqual(
      single1.slice().sort(),
    );
  });

  it("handles empty inputs gracefully for getTagsForPhotoIDs and getPhotosWithTags", async () => {
    const emptyMap = await getTagsForPhotoIDs([]);
    expect(emptyMap.size).toBe(0);

    const emptyPhotos = await getPhotosWithTags([]);
    expect(emptyPhotos).toEqual([]);

    const featured = await getPhotosWithTags([PhotoTags.Featured]);
    expect(Array.isArray(featured)).toBe(true);
  });
});
