import desert from "../../../public/plates/stage0.jpg";
import ice from "../../../public/plates/stage3.jpg";
import clouds from "../../../public/plates/stage4.jpg";

/** Top-down ground plates (Adobe Firefly outpaints, made to wrap vertically). Stages without one are fully procedural. */
const urls: (string | null)[] = [desert, null, null, ice, clouds, null];
export const plateUrl = (stage: number) => urls[stage] ?? null;
