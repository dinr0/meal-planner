// Local replacements for the Muse-runtime SDK helpers the client used:
// SafeAreaTopScrim + fileToBase64 and the actionFields macro.
import type { CSSProperties } from "react";

/** Fixed scrim behind the top safe area (notch / status bar). */
export function SafeAreaTopScrim({
  backgroundColor,
}: {
  backgroundColor: string;
}): React.ReactElement {
  const style: CSSProperties = {
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    height: "env(safe-area-inset-top, 0px)",
    backgroundColor,
    zIndex: 50,
    pointerEvents: "none",
  };
  return <div aria-hidden="true" style={style} />;
}

/** Reads a File into base64 (for photo imports / snap-a-meal). */
export function fileToBase64(
  file: File,
): Promise<{ dataBase64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Couldn't read that file."));
        return;
      }
      const comma = result.indexOf(",");
      const dataBase64 = comma >= 0 ? result.slice(comma + 1) : result;
      resolve({ dataBase64, mimeType: file.type || "image/jpeg" });
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Local `actionFields` replacement: a nested Proxy where
 * `FIELDS.<action>.<field>` spreads as `{ name: "<field>" }` onto inputs.
 * Only the `name` prop is relied on (verified usages: setPlanEntry.customName,
 * addCookbook.name, importRecipeFromUrl.url, importRecipeFromText.text,
 * chatWithChef.message, addRecipe.name/servings/timeMinutes/mealType/cuisine/
 * diet/calories/protein/carbs/fat/sourceUrl/notes, addGroceryItem.name).
 */
export function actionFields<_T>(): {
  [action: string]: { [field: string]: { name: string } };
} {
  const fieldProxy = new Proxy(
    {},
    {
      get(_target, field: string) {
        return { name: field };
      },
    },
  );
  return new Proxy(
    {},
    {
      get(_target, _action: string) {
        return fieldProxy;
      },
    },
  ) as never;
}
