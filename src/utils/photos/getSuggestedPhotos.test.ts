import { getAllPhotographyPhotoIDs, PhotoIdType } from "../cdn/cdnAssets";
import { getSuggestedPhotos } from "./getSuggestedPhotos";

describe("getSuggestedPhotos", () => {
  it("returns unique deterministic suggestions for a given photo ID", () => {
    const target: PhotoIdType =
      "photography/Transamerica_Building_San_Francisco_Drone_Vertical_jpg";
    const suggestions = getSuggestedPhotos(target, 3);
    expect(suggestions).toHaveLength(3);
    expect(new Set(suggestions).size).toBe(3);
    expect(suggestions).not.toContain(target);
    expect(getSuggestedPhotos(target, 3)).toEqual(suggestions);
  });

  it("terminates and returns valid unique suggestions for index 0 (previously infinite loop)", () => {
    const allPhotos = getAllPhotographyPhotoIDs();
    const firstPhoto = allPhotos[0];
    const suggestions = getSuggestedPhotos(firstPhoto, 10);

    expect(suggestions).toHaveLength(10);
    expect(new Set(suggestions).size).toBe(10);
    expect(suggestions).not.toContain(firstPhoto);
    expect(suggestions.every((id) => typeof id === "string")).toBe(true);
  });

  it("handles the second and last photo indices without overflow or duplicates", () => {
    const allPhotos = getAllPhotographyPhotoIDs();
    for (const target of [allPhotos[1], allPhotos[allPhotos.length - 1]]) {
      const suggestions = getSuggestedPhotos(target, 15);
      expect(suggestions).toHaveLength(15);
      expect(new Set(suggestions).size).toBe(15);
      expect(suggestions).not.toContain(target);
    }
  });

  it("handles unknown photo IDs safely without emitting undefined", () => {
    const suggestions = getSuggestedPhotos(
      "photography/nonexistent_photo_jpg" as PhotoIdType,
      5,
    );
    expect(suggestions).toHaveLength(5);
    expect(new Set(suggestions).size).toBe(5);
    expect(suggestions.every((id) => typeof id === "string")).toBe(true);
  });

  it("handles non-positive and oversized n gracefully", () => {
    const allPhotos = getAllPhotographyPhotoIDs();
    const firstPhoto = allPhotos[0];

    expect(getSuggestedPhotos(firstPhoto, 0)).toEqual([]);
    expect(getSuggestedPhotos(firstPhoto, -5)).toEqual([]);

    const capped = getSuggestedPhotos(firstPhoto, allPhotos.length + 50);
    expect(capped).toHaveLength(allPhotos.length - 1);
    expect(new Set(capped).size).toBe(allPhotos.length - 1);
    expect(capped).not.toContain(firstPhoto);
  });
});
