/** Stand-ins for scripts/flow: log instead of acting. */
export const useAction = async (actor, id, options) => console.log("use", id, options);
export const freeMines = () => 0;
export const canRetool = () => false;
export const retool = async () => console.log("retool");
