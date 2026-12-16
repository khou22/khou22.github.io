import { parseArgs } from "node:util";
import { PhotoTags } from "@/constants/photoTags/photoTags";
import {
  closeReadOnlyPhotoDb,
  connectToPhotoDb,
  getAllPhotoIdsInDb,
  getAllPhotoTagsInDb,
} from "@/data/photos/photoDbManager";
import { isPhotoID } from "@/utils/cdn/cdnAssets";

const args = parseArgs({
  options: {
    "dry-run": {
      type: "boolean",
      default: true,
    },
  },
  allowNegative: true,
});

const main = async () => {
  try {
    const photoIdsInDB = await getAllPhotoIdsInDb();
    const photoTagsInDB = await getAllPhotoTagsInDb();
    console.log(Array.from(photoIdsInDB));

    const { "dry-run": dryRun } = args.values;

    // Corrupt IDs in the SQLite DB.
    const corruptIDs = new Set<string>();
    const corruptTags = new Set<string>();

    photoIdsInDB.forEach((photoID) => {
      if (!isPhotoID(photoID)) {
        corruptIDs.add(photoID);
      }
    });

    photoTagsInDB.forEach((tag) => {
      // Determine if the tag is a valid PhotoTags enum.
      if (!Object.values(PhotoTags).includes(tag as PhotoTags)) {
        corruptTags.add(tag);
      }
    });

    console.log(
      `Found ${corruptIDs.size} corrupt IDs:\n\t${Array.from(corruptIDs).join(
        ",\n\t",
      )}`,
    );
    console.log(
      `Found ${corruptTags.size} corrupt tags:\n\t${Array.from(
        corruptTags,
      ).join(",\n\t")}`,
    );

    if (!dryRun) {
      const photoIDsToDelete = Array.from(corruptIDs);
      const photoTagsToDelete = Array.from(corruptTags);
      const db = await connectToPhotoDb();

      try {
        await db.exec("BEGIN TRANSACTION");

        if (photoIDsToDelete.length > 0) {
          const placeholders = photoIDsToDelete.map(() => "?").join(", ");
          const deletedTags = await db.run(
            `DELETE FROM photo_tags WHERE photo_id IN (${placeholders})`,
            ...photoIDsToDelete,
          );
          console.log(`Deleted ${deletedTags.changes} tags from the DB`);

          const deletedPhotos = await db.run(
            `DELETE FROM photo_metadata WHERE photo_id IN (${placeholders})`,
            ...photoIDsToDelete,
          );
          console.log(
            `Deleted ${deletedPhotos.changes} photo metadata records from the DB`,
          );
        }

        if (photoTagsToDelete.length > 0) {
          const placeholders = photoTagsToDelete.map(() => "?").join(", ");
          const deletedPhotoTags = await db.run(
            `DELETE FROM photo_tags WHERE tag_name IN (${placeholders})`,
            ...photoTagsToDelete,
          );
          console.log(
            `Deleted ${deletedPhotoTags.changes} photo tags from the DB`,
          );
        }

        await db.exec("COMMIT");
      } catch (error) {
        await db.exec("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        await db.close();
      }
    }
  } finally {
    await closeReadOnlyPhotoDb();
  }
};

main();
