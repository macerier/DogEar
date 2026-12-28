// The version of this build and where the project lives.
import { version } from "../../package.json";

export const APP_VERSION = version;

export const PROJECT_URL = "https://github.com/macerier/DogEar";
const file = (name: string) => `${PROJECT_URL}/blob/main/${name}`;
export const GUIDE_URL = file("GUIDE.md");
export const CHANGELOG_URL = file("CHANGELOG.md");
export const LICENSE_URL = file("LICENSE");
export const NOTICES_URL = file("THIRD-PARTY-NOTICES.md");
