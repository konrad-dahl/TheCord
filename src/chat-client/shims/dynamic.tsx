// Stands in for "next/dynamic" in the chat client's bundle: a component whose code is fetched the first time it is drawn.
// Vite splits the `import()` into its own hashed file, as Next does. There is no server render, so `ssr` has nothing to decide.
import { Suspense, lazy, type ComponentType, type ReactNode } from "react";

type Loaded<P> = ComponentType<P> | { default: ComponentType<P> };
type Options = { ssr?: boolean; loading?: ComponentType<unknown> | (() => ReactNode) };

export default function dynamic<P extends object = object>(load: () => Promise<Loaded<P>>, options: Options = {}): ComponentType<P> {
  const Lazy = lazy(async () => {
    const loaded = await load();
    return "default" in loaded && loaded.default ? { default: loaded.default } : { default: loaded as ComponentType<P> };
  });
  const Loading = options.loading as ComponentType | undefined;
  function Dynamic(props: P) {
    return (
      <Suspense fallback={Loading ? <Loading /> : null}>
        <Lazy {...(props as P & React.JSX.IntrinsicAttributes)} />
      </Suspense>
    );
  }
  return Dynamic;
}
