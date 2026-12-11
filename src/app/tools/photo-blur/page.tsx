import { Metadata } from "next";
import { PhotoBlurTool } from "./PhotoBlurTool";
import { PageWrapper } from "@/components/organisms/PageWrapper/PageWrapper";

export const metadata: Metadata = {
  title: "Photo Blur Tool | Kevin Hou",
};

const PhotoBlurPage = () => {
  return (
    <PageWrapper maxWidth="wide">
      <h1 className="mb-4 text-center leading-loose">Photo Blur Tool</h1>
      <p>
        Simple, free, and easy to use photo blur tool to remove distractions
        from your photos and hide sensitive information. Redacted areas are
        replaced with non-deterministically scrambled, color-matched pixels
        before blurring so original details cannot be reversed.
      </p>
      <PhotoBlurTool />
    </PageWrapper>
  );
};

export default PhotoBlurPage;
