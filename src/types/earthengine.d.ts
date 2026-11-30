declare module "@google/earthengine" {
  type Callback<T> = (result: T | undefined, error?: string) => void;
  interface Image {
    select(bands: string | string[]): Image;
    divide(other: Image | number): Image;
    multiply(other: Image | number): Image;
    add(other: number): Image;
    sqrt(): Image;
    gt(value: number): Image;
    updateMask(mask: Image): Image;
    rename(names: string | string[]): Image;
    addBands(other: Image): Image;
    reduce(reducer: unknown): Image;
    reduceRegion(options: { reducer: unknown; geometry: unknown; scale: number }): {
      evaluate(callback: Callback<Record<string, number | null>>): void;
    };
    getMapId(options: { min: number | number[]; max: number | number[]; palette?: string[] }, callback: Callback<{ urlFormat: string }>): void;
  }
  interface ImageCollection {
    filterDate(start: string, end: string): ImageCollection;
    filter(filter: unknown): ImageCollection;
    mosaic(): Image;
    median(): Image;
    select(bands: string | string[]): ImageCollection;
  }
  const ee: {
    data: {
      authenticateViaPrivateKey(key: { client_email: string; private_key: string }, success: () => void, error: (message: string) => void): void;
    };
    initialize(baseUrl: null, tileUrl: null, success: () => void, error: (message: string) => void, xsrfToken: null, project: string): void;
    ImageCollection(id: string): ImageCollection;
    Image: { constant(values: number[]): Image };
    Geometry: { Point(coordinates: number[]): unknown };
    Filter: { lt(field: string, value: number): unknown };
    Reducer: { first(): unknown; sum(): unknown };
  };
  export = ee;
}
