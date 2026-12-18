// クラウド保存の差し込み口。
// 現時点ではプロバイダ未接続。メモごとの「クラウド保存」設定だけを保持し、
// 後で Google Drive / Firebase などを実装したら setCloudProvider() で登録する。
//
// provider の形:
//   { name: string, save(note): Promise<void>, remove(id): Promise<void> }

let provider = null;

export function setCloudProvider(p) { provider = p; }
export function cloudReady() { return !!provider; }
export function cloudName() { return provider?.name ?? '未接続'; }

export async function syncNote(note) {
  if (!note.cloud || !provider) return { ok: false, skipped: true };
  try {
    await provider.save(note);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e };
  }
}
