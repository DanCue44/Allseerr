export interface AudibleContributor {
  asin?: string;
  name: string;
}

export interface AudibleProduct {
  asin: string;
  title?: string;
  subtitle?: string;
  authors?: AudibleContributor[];
  narrators?: AudibleContributor[];
  // From the product_attrs response group
  runtime_length_min?: number;
  // From the media response group, keyed by image size
  product_images?: Record<string, string>;
  // From the series response group, the series the book belongs to and
  // its place there, such as "1" or "2.5"
  series?: AudibleSeries[];
  release_date?: string;
  language?: string;
  // From the relationships response group. A series lists its books here.
  relationships?: AudibleRelationship[];
}

export interface AudibleRelationship {
  asin?: string;
  relationship_to_product?: string;
  relationship_type?: string;
  // The place in the series as shown, such as "2" or "1-3"
  sequence?: string;
  // The place in the series as a number to order by
  sort?: string;
}

export interface AudibleProductResponse {
  product?: AudibleProduct;
}

export interface AudibleSeries {
  asin?: string;
  title?: string;
  sequence?: string;
}

export interface AudibleProductsResponse {
  products?: AudibleProduct[];
  total_results?: number;
}
