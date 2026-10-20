import { env } from "./env";
import { uploadsDirectory } from "./mediaStorage";
import { ImageStorage } from "../storage/imageStorage";
import { LocalImageStorage } from "../storage/localImageStorage";
import { SupabaseImageStorage } from "../storage/supabaseImageStorage";

export function createImageStorage(): ImageStorage {
  if (env.IMAGE_STORAGE_PROVIDER === "supabase") {
    return new SupabaseImageStorage({
      projectUrl: env.SUPABASE_URL,
      secretKey: env.SUPABASE_SECRET_KEY,
      bucket: env.SUPABASE_STORAGE_BUCKET,
    });
  }

  return new LocalImageStorage(uploadsDirectory);
}

export const imageStorage = createImageStorage();
