import { useFetcher } from "react-router";
import { mediaTypeLabel, SERIES_TYPES, type SeriesType } from "../lib/media";
import { Select } from "./Select";

/** Automatic follows the series' books; any other choice stays whatever they are. It changes no book. */
export function SeriesTypePicker({ type, own, automatic }: { type: SeriesType; own: boolean; automatic: SeriesType }) {
  const fetcher = useFetcher<{ error?: string }>();
  const value = own ? type : "";
  return (
    <fetcher.Form method="post" className="mb-3 flex flex-wrap items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
      <input type="hidden" name="intent" value="set_type" />
      <label className="flex items-center gap-2">
        Type
        <Select key={value} name="type" aria-label="Type" defaultValue={value} onChange={(e) => fetcher.submit(e.currentTarget.form)}>
          <option value="">Automatic ({mediaTypeLabel(automatic)})</option>
          {SERIES_TYPES.map((t) => <option key={t} value={t}>{mediaTypeLabel(t)}</option>)}
        </Select>
      </label>
      {fetcher.data?.error ? <span role="alert" className="text-red-600 dark:text-red-400">{fetcher.data.error}</span> : null}
    </fetcher.Form>
  );
}
