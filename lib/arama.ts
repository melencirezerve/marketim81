import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { Category, Product } from '@/context/catalog-context';
import { supabase } from '@/lib/supabase';

// ---------------------------------------------------------------- eşleştirme

const HARF_ESLE: Record<string, string> = {
  ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u',
};

// "SÜT", "süt", "sut" aynı sonuç versin. Sunucudaki _arama_normal() ile aynı kural.
export function aramaNormal(metin: string): string {
  return metin
    .replace(/[İI]/g, 'i')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '') // ayrık yazılmış noktalar/şapkalar (ü = u + ¨)
    .replace(/[çğıöşüâîû]/g, (h) => HARF_ESLE[h] ?? h)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Ürün adı + alt kategori + kategori adları içinde, aranan her kelime geçmeli
// ("ankara makarna" → adında/kategorisinde ikisi de geçen ürünler).
export function useUrunArama(products: Product[], categories: Category[]) {
  const aramaMetinleri = useMemo(() => {
    const kategoriAd = new Map(categories.map((k) => [k.id, k.ad]));
    return new Map(
      products.map((u) => [
        u.id,
        ' ' + aramaNormal([u.ad, u.altKategori, ...u.categoryIds.map((id) => kategoriAd.get(id) ?? '')].join(' ')),
      ])
    );
  }, [products, categories]);

  return useCallback(
    (urun: Product, kelime: string) => {
      const parcalar = aramaNormal(kelime).split(' ').filter(Boolean);
      if (parcalar.length === 0) return true;
      const metin = aramaMetinleri.get(urun.id) ?? '';
      return parcalar.every((p) => metin.includes(p));
    },
    [aramaMetinleri]
  );
}

// ---------------------------------------------------------------- kayıt (isimsiz)

type Ekran = 'ana' | 'kategori';
type Etkilesim = 'urun_acildi' | 'sepete_eklendi';

const BEKLEME_MS = 1500; // yazmayı bıraktıktan sonra; yarım kelimeler ("fil") kaydedilmesin
const TEKRAR_SURESI_MS = 10 * 60_000; // aynı aramayı 10 dk içinde ikinci kez sayma

const sonKayitlar = new Map<string, { zaman: number; id: Promise<string | null> }>();

function kaydiGonder(kelime: string, normal: string, sonucSayisi: number, ekran: Ekran, kategoriId?: string) {
  const anahtar = `${ekran}|${kategoriId ?? ''}|${normal}`;
  const onceki = sonKayitlar.get(anahtar);
  if (onceki && Date.now() - onceki.zaman < TEKRAR_SURESI_MS) return onceki.id;

  const id = Promise.resolve(
    supabase.rpc('arama_kaydet', {
      p_kelime: kelime,
      p_sonuc_sayisi: sonucSayisi,
      p_ekran: ekran,
      p_kategori_id: kategoriId ?? null,
    })
  ).then(
    ({ data, error }) => (error ? null : ((data as string | null) ?? null)),
    () => null
  );
  sonKayitlar.set(anahtar, { zaman: Date.now(), id });
  return id;
}

function etkilesimGonder(aramaId: Promise<string | null>, tur: Etkilesim, urunId: string) {
  aramaId.then((id) => {
    if (!id) return;
    Promise.resolve(supabase.rpc('arama_etkilesim', { p_arama_id: id, p_tur: tur, p_urun_id: urunId })).catch(
      () => {}
    );
  });
}

// Aramadan açılan ürün sayfasında "Sepete ekle" de o aramaya yazılsın.
let detaydakiArama: { urunId: string; zaman: number; id: Promise<string | null> } | null = null;

export function urunSayfasindanSepete(urunId: string) {
  if (detaydakiArama?.urunId !== urunId || Date.now() - detaydakiArama.zaman > 30 * 60_000) return;
  etkilesimGonder(detaydakiArama.id, 'sepete_eklendi', urunId);
  detaydakiArama = null;
}

// Ekrandaki arama kutusunu kaydeder; dönen fonksiyon, sonuçlardan ürün açma /
// sepete eklemeyi o aramaya bağlar (arama kutusu boşsa hiçbir şey yapmaz).
export function useAramaKaydi(kelime: string, sonucSayisi: number, ekran: Ekran, kategoriId?: string) {
  const bekleyen = useRef<(() => Promise<string | null>) | null>(null);
  const zamanlayici = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aktif = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    const normal = aramaNormal(kelime);
    if (normal.length < 2) {
      bekleyen.current = null;
      aktif.current = null;
      return;
    }
    const gonder = () => {
      bekleyen.current = null;
      aktif.current = kaydiGonder(kelime.trim(), normal, sonucSayisi, ekran, kategoriId);
      return aktif.current;
    };
    bekleyen.current = gonder;
    zamanlayici.current = setTimeout(gonder, BEKLEME_MS);
    return () => {
      if (zamanlayici.current) clearTimeout(zamanlayici.current);
    };
  }, [kelime, sonucSayisi, ekran, kategoriId]);

  // Ekrandan beklemedeki aramayla çıkılırsa onu da kaydet.
  useEffect(() => () => void bekleyen.current?.(), []);

  return useCallback((tur: Etkilesim, urunId: string) => {
    if (zamanlayici.current) clearTimeout(zamanlayici.current);
    const id = bekleyen.current ? bekleyen.current() : aktif.current;
    if (tur === 'urun_acildi') detaydakiArama = id ? { urunId, zaman: Date.now(), id } : null;
    if (id) etkilesimGonder(id, tur, urunId);
  }, []);
}
