// The menus (web/menu.tsx) are a script of their own, which is loaded after the first paint. Until it is there, a
// menu is its button alone.
import { useEffect, useRef, useState } from "react";

/**
 * The menus, once they are loaded: each then takes its button's place, with the keyboard's focus if the button had
 * it. A press before that opens the menu when it is there, and asks for it again if it could not be loaded.
 */
export function useMenus() {
  const [menus, setMenus] = useState<typeof import("./menu.tsx")>();
  const [pressed, setPressed] = useState(false);
  const [focused, setFocused] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  function load() {
    import("./menu.tsx").then(
      (loaded) => {
        setFocused(document.activeElement === button.current);
        setMenus(() => loaded);
      },
      () => {},
    );
  }
  useEffect(load, []);
  const press = () => {
    if (pressed) load();
    setPressed(true);
  };
  // By the pointer's press and not its click alone: the menu may take the button's place between the two.
  return {
    menus,
    button: { ref: button, onPointerDown: press, onClick: press },
    defaultOpen: pressed,
    autoFocus: focused,
  };
}
