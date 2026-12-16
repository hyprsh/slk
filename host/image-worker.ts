// The worker thread that prepares the images the agent reads (host/images.ts). The build compiles this file into the
// executables as an entry point of its own: a worker runs only code that is in the executable.
import { serve } from "./images.ts";

serve();
