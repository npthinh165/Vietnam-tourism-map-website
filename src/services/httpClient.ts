export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
let csrfToken: string | null = null;
export function setCsrfToken(value: string | null) {
  csrfToken = value;
}
function waitForRetry(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 3000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
export async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const readOnly = ["GET", "HEAD"].includes(method);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  // Free hosting can take over 50 seconds to wake up. Only reads may be
  // replayed: a failed write response does not mean the write was not applied.
  const timeout = setTimeout(abort, readOnly ? 90000 : 20000);
  try {
    let response: Response;
    while (true) {
      controller.signal.throwIfAborted();
      try {
        response = await fetch(`/api${path}`, {
          method,
          credentials: "same-origin",
          signal: controller.signal,
          headers: {
            ...(!["GET", "HEAD"].includes(method)
              ? { "Content-Type": "application/json" }
              : {}),
            ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
          },
          ...(options.body !== undefined
            ? { body: JSON.stringify(options.body) }
            : {}),
        });
      } catch (error) {
        if (!readOnly || controller.signal.aborted) throw error;
        await waitForRetry(controller.signal);
        continue;
      }
      if (!readOnly || ![502, 503, 504].includes(response.status)) break;
      await response.body?.cancel();
      await waitForRetry(controller.signal);
    }
    if (response.status === 204) return undefined as T;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401 && !path.startsWith("/auth/"))
        window.dispatchEvent(new Event("travel:session-expired"));
      throw new ApiError(
        data?.error ||
          ([502, 503, 504].includes(response.status)
            ? "Chưa kết nối được dịch vụ. Vui lòng thử lại sau ít phút."
            : "Không thể hoàn tất yêu cầu."),
        response.status,
      );
    }
    if (data === null)
      throw new ApiError("Máy chủ trả về dữ liệu không hợp lệ.", 502);
    return data as T;
  } catch (error) {
    if (error instanceof ApiError || options.signal?.aborted) throw error;
    throw new ApiError(
      controller.signal.aborted
        ? readOnly
          ? "Dịch vụ chưa sẵn sàng sau thời gian chờ. Vui lòng thử lại."
          : "Yêu cầu quá thời gian. Kiểm tra kết quả trước khi thử lại."
        : "Chưa kết nối được máy chủ. Vui lòng thử lại.",
      0,
    );
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
}
