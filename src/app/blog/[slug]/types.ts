export type BlogPageParams = {
  params: Promise<{
    /**
     * Slug of the blog post.
     */
    slug: string;
  }>;
};
