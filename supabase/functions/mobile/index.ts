import { handle } from "./api.ts";

Deno.serve((request) => handle(request, (key) => Deno.env.get(key)));
