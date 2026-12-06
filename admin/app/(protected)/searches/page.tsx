'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';

type Kelime = {
  kelime: string;
  kelime_normal: string;
  arama: number;
  sonucsuz: number;
  acilan: number;
  sepete: number;
  ort_sonuc: number;
  son_arama: string;
  en_cok_eklenen: string | null;
  en_cok_eklenen_adet: number | null;
};
type Rapor = {
  ozet: { toplam: number; benzersiz: number; sonucsuz: number; sonuclu: number; sepete: number; sonuclu_sepete: number };
  kelimeler: Kelime[];
};

type Aralik = 'bugun' | 'yedi' | 'otuz' | 'buay' | 'gecenay';
type Sekme = 'sonucsuz' | 'alinmayan' | 'tumu';

const ARALIKLAR: { id: Aralik; ad: string }[] = [
  { id: 'bugun', ad: 'Bugün' },
  { id: 'yedi', ad: 'Son 7 gün' },
  { id: 'otuz', ad: 'Son 30 gün' },
  { id: 'buay', ad: 'Bu ay' },
  { id: 'gecenay', ad: 'Geçen ay' },
];

const SEKMELER: { id: Sekme; ad: string; aciklama: string }[] = [
  {
    id: 'sonucsuz',
    ad: 'Bulunamayanlar',
    aciklama: 'Müşteri aradı, uygulamada hiç ürün çıkmadı. Satmadığınız ama istenen ürünler burada.',
  },
  {
    id: 'alinmayan',
    ad: 'Bulundu ama alınmadı',
    aciklama:
      'Arama sonuç verdi ama müşteri çoğu zaman sepete eklemedi. Elinizdeki ürün, aranan marka/çeşit olmayabilir.',
  },
  { id: 'tumu', ad: 'Tüm aramalar', aciklama: 'En çok aranandan aza doğru.' },
];

// "Bulundu ama alınmadı" için: en az bu kadar sonuçlu arama ve sepete ekleme oranı bunun altında.
const ALINMAYAN_MIN_ARAMA = 3;
const ALINMAYAN_MAX_ORAN = 0.25;

const gunBasi = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function araligiHesapla(aralik: Aralik): [Date, Date] {
  const bugun = gunBasi(new Date());
  const yarin = new Date(bugun.getFullYear(), bugun.getMonth(), bugun.getDate() + 1);
  switch (aralik) {
    case 'bugun':
      return [bugun, yarin];
    case 'yedi':
      return [new Date(bugun.getFullYear(), bugun.getMonth(), bugun.getDate() - 6), yarin];
    case 'otuz':
      return [new Date(bugun.getFullYear(), bugun.getMonth(), bugun.getDate() - 29), yarin];
    case 'buay':
      return [new Date(bugun.getFullYear(), bugun.getMonth(), 1), yarin];
    case 'gecenay':
      return [new Date(bugun.getFullYear(), bugun.getMonth() - 1, 1), new Date(bugun.getFullYear(), bugun.getMonth(), 1)];
  }
}

const yuzde = (pay: number, payda: number) => (payda > 0 ? `%${Math.round((pay / payda) * 100)}` : '–');

export default function SearchesPage() {
  const [aralik, setAralik] = useState<Aralik>('otuz');
  const [sekme, setSekme] = useState<Sekme>('sonucsuz');
  const [rapor, setRapor] = useState<Rapor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const [bas, bit] = araligiHesapla(aralik);
    let iptal = false;
    supabase
      .rpc('arama_raporu', { p_baslangic: bas.toISOString(), p_bitis: bit.toISOString() })
      .then(({ data, error: rpcError }) => {
        if (iptal) return;
        if (rpcError) setError(rpcError.message);
        else {
          setError(null);
          setRapor(data as Rapor);
        }
        setLoading(false);
      });
    return () => {
      iptal = true;
    };
  }, [aralik]);

  const satirlar = useMemo(() => {
    const liste = rapor?.kelimeler ?? [];
    if (sekme === 'sonucsuz') {
      return liste.filter((k) => k.sonucsuz > 0).sort((a, b) => b.sonucsuz - a.sonucsuz || b.arama - a.arama);
    }
    if (sekme === 'alinmayan') {
      return liste
        .filter((k) => {
          const sonuclu = k.arama - k.sonucsuz;
          return sonuclu >= ALINMAYAN_MIN_ARAMA && k.sepete / sonuclu < ALINMAYAN_MAX_ORAN;
        })
        .sort((a, b) => b.arama - b.sonucsuz - (a.arama - a.sonucsuz));
    }
    return liste;
  }, [rapor, sekme]);

  const csvIndir = () => {
    const veri = [
      ['Aranan', 'Arama', 'Sonuçsuz', 'Ort. sonuç', 'Ürün açılan', 'Sepete eklenen', 'En çok eklenen ürün', 'Son arama'],
      ...satirlar.map((k) => [
        k.kelime,
        k.arama,
        k.sonucsuz,
        k.ort_sonuc,
        k.acilan,
        k.sepete,
        k.en_cok_eklenen ?? '',
        new Date(k.son_arama).toLocaleString('tr-TR'),
      ]),
    ];
    // Türkçe Excel ; ayırıcı ve virgüllü ondalık bekliyor; BOM ile UTF-8 doğru açılır.
    const csv = veri
      .map((r) =>
        r.map((h) => `"${(typeof h === 'number' ? String(h).replace('.', ',') : String(h)).replace(/"/g, '""')}"`).join(';')
      )
      .join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `aramalar-${sekme}-${aralik}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const o = rapor?.ozet;
  const aktifSekme = SEKMELER.find((s) => s.id === sekme)!;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Arama Analizi</h1>
        <button
          onClick={csvIndir}
          disabled={!rapor || satirlar.length === 0}
          className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          Excel&apos;e aktar (CSV)
        </button>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {ARALIKLAR.map((a) => (
          <button
            key={a.id}
            onClick={() => {
              setLoading(true);
              setAralik(a.id);
            }}
            className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
              aralik === a.id ? 'bg-emerald-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-100'
            }`}>
            {a.ad}
          </button>
        ))}
      </div>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}
      {loading || !o ? (
        <p className="text-sm text-gray-500">Yükleniyor...</p>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kart baslik="Arama" deger={String(o.toplam)} alt={`${o.benzersiz} farklı kelime`} />
            <Kart
              baslik="Sonuç bulunamayan"
              deger={String(o.sonucsuz)}
              alt={`aramaların ${yuzde(o.sonucsuz, o.toplam)}'i`}
              renk={o.sonucsuz > 0 ? 'red' : undefined}
            />
            <Kart
              baslik="Aramadan sepete"
              deger={yuzde(o.sonuclu_sepete, o.sonuclu)}
              alt="sonuç çıkan aramalarda"
              renk="emerald"
            />
            <Kart baslik="Sepete eklenen" deger={String(o.sepete)} alt="aramadan sonra" />
          </div>

          <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <div className="flex flex-wrap gap-1 border-b border-gray-200 px-3 pt-3">
              {SEKMELER.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setSekme(s.id)}
                  className={`rounded-t-lg px-3 py-2 text-sm font-semibold ${
                    sekme === s.id ? 'border-b-2 border-emerald-600 text-emerald-700' : 'text-gray-500 hover:text-gray-800'
                  }`}>
                  {s.ad}
                </button>
              ))}
            </div>
            <p className="px-4 py-2 text-xs text-gray-500">{aktifSekme.aciklama}</p>
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 text-left font-semibold text-gray-600">Aranan</th>
                  <th className="px-4 py-2 text-right font-semibold text-gray-600">Arama</th>
                  <th className="px-4 py-2 text-right font-semibold text-gray-600">Sonuçsuz</th>
                  <th className="px-4 py-2 text-right font-semibold text-gray-600">Ürün açılan</th>
                  <th className="px-4 py-2 text-right font-semibold text-gray-600">Sepete</th>
                  <th className="px-4 py-2 text-left font-semibold text-gray-600">En çok eklenen ürün</th>
                  <th className="px-4 py-2 text-right font-semibold text-gray-600">Son arama</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {satirlar.map((k) => (
                  <tr key={k.kelime_normal}>
                    <td className="px-4 py-2 font-medium text-gray-900">{k.kelime}</td>
                    <td className="px-4 py-2 text-right text-gray-900">{k.arama}</td>
                    <td className={`px-4 py-2 text-right ${k.sonucsuz > 0 ? 'font-semibold text-red-600' : 'text-gray-400'}`}>
                      {k.sonucsuz}
                    </td>
                    <td className="px-4 py-2 text-right text-gray-600">{k.acilan}</td>
                    <td className="px-4 py-2 text-right text-gray-600">
                      {k.sepete}
                      <span className="ml-1 text-xs text-gray-400">({yuzde(k.sepete, k.arama - k.sonucsuz)})</span>
                    </td>
                    <td className="px-4 py-2 text-gray-600">
                      {k.en_cok_eklenen ? (
                        <>
                          {k.en_cok_eklenen}
                          <span className="ml-1 text-xs text-gray-400">×{k.en_cok_eklenen_adet}</span>
                        </>
                      ) : (
                        <span className="text-gray-300">–</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right text-xs text-gray-400">
                      {new Date(k.son_arama).toLocaleString('tr-TR', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                  </tr>
                ))}
                {satirlar.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-center text-gray-400">
                      {o.toplam === 0
                        ? 'Bu aralıkta kayıtlı arama yok. Kayıt, yeni mobil sürümle başlar.'
                        : 'Bu listede gösterilecek arama yok.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-gray-400">
            Aramalar isimsiz kaydedilir; kimin aradığı tutulmaz. “sut” ve “süt” gibi yazımlar tek satırda toplanır.
          </p>
        </>
      )}
    </div>
  );
}

function Kart({ baslik, deger, alt, renk }: { baslik: string; deger: string; alt?: string; renk?: 'red' | 'emerald' }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="text-xs font-semibold text-gray-500">{baslik}</div>
      <div
        className={`mt-1 text-xl font-extrabold ${
          renk === 'red' ? 'text-red-600' : renk === 'emerald' ? 'text-emerald-700' : 'text-gray-900'
        }`}>
        {deger}
      </div>
      {alt && <div className="mt-0.5 text-xs text-gray-400">{alt}</div>}
    </div>
  );
}
