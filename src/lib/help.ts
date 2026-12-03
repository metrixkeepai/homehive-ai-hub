import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
export function useHelp(admin: boolean, identity: string, audience?: "business" | "individual") {
  return useQuery({
    queryKey: ["help", admin, identity, audience],
    refetchOnMount: "always",
    staleTime: 0,
    queryFn: async () => {
      let categories = supabase
        .from("help_categories")
        .select("*")
        .order("sort_order")
        .order("name");
      let articles = supabase.from("help_articles").select("*").order("sort_order").order("title");
      if (!admin) {
        categories = categories.eq("published", true);
        articles = articles.eq("published", true);
        if (audience) articles = articles.in("audience", ["all", audience]);
      }
      const [c, a] = await Promise.all([categories, articles]);
      if (c.error || a.error) throw Error("Help content is unavailable.");
      return { categories: c.data, articles: a.data };
    },
  });
}
