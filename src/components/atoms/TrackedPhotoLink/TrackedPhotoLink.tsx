"use client";

import Link from "next/link";
import React from "react";
import { trackSelectItem } from "@/utils/analytics/ga";
import { getPhotoName, PhotoIdType } from "@/utils/cdn/cdnAssets";
import { PAGES } from "@/utils/pages";

type TrackedPhotoLinkProps = {
  photoID: PhotoIdType;
  listName: string;
  index?: number;
  title?: string;
  className?: string;
  children: React.ReactNode;
};

/**
 * Client link wrapper for photo cards that fires a GA4 `select_item` event on
 * click while keeping the parent page as a Server Component.
 */
export const TrackedPhotoLink: React.FC<TrackedPhotoLinkProps> = ({
  photoID,
  listName,
  index,
  title,
  className,
  children,
}) => {
  return (
    <Link
      href={PAGES.PHOTOGRAPHY.PHOTO(photoID)}
      title={title ?? getPhotoName(photoID)}
      className={className}
      onClick={() => trackSelectItem(photoID, listName, index)}
    >
      {children}
    </Link>
  );
};
