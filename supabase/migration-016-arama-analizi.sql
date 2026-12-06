-- Bu migration'ı Supabase SQL Editor'de çalıştırın.
-- Arama analizi: müşterilerin uygulamada ne aradığını, kaç sonuç bulduğunu ve
-- aramadan sonra ürün açıp sepete ekleyip eklemediğini kaydeder.
--
-- * Kayıtlar İSİMSİZ: kullanıcı, telefon, cihaz bilgisi tutulmaz.
-- * Mobil uygulama yazmayı bıraktıktan ~1,5 sn sonra son kelimeyi bir kez
--   gönderir (arama_kaydet). Tabloya doğrudan yazma izni yok; yalnızca RPC.
-- * Sonuçtan ürün açma / sepete ekleme: arama_etkilesim.
-- * Admin raporu: arama_raporu (yalnızca admin).

create table public.arama_kayitlari (
  id                      uuid primary key default gen_random_uuid(),
  created_at              timestamptz not null default now(),
  kelime                  text not null,          -- müşterinin yazdığı (küçük harf, kırpılmış)
  kelime_normal           text not null,          -- gruplama için: Türkçe karakter/noktalama farkı yok ("sut" = "süt")
  ekran                   text not null check (ekran in ('ana', 'kategori')),
  kategori_id             text,                   -- kategori ekranında aranan kategori
  sonuc_sayisi            integer not null check (sonuc_sayisi >= 0),
  urun_acildi             boolean not null default false,
  acilan_urun_id          uuid references public.products(id) on delete set null,
  sepete_eklendi          boolean not null default false,
  sepete_eklenen_urun_id  uuid references public.products(id) on delete set null
);
create index arama_kayitlari_tarih_idx on public.arama_kayitlari (created_at);
alter table public.arama_kayitlari enable row level security;
create policy arama_kayitlari_admin_select on public.arama_kayitlari for select to authenticated
  using (public.is_admin());

-- "Süt", "SÜT", "sut", "süt." aynı gruba düşsün.
create or replace function public._arama_normal(p text)
returns text language sql immutable set search_path = public as $body$
  select btrim(regexp_replace(
    regexp_replace(
      lower(translate(regexp_replace(coalesce(p, ''), '[\u0300-\u036f]', '', 'g'),
                      'İIıÇçĞğÖöŞşÜüÂâÎîÛû', 'iiiccggoossuuaaiiuu')),
      '[^a-z0-9]+', ' ', 'g'),
    '\s+', ' ', 'g'));
$body$;

create or replace function public.arama_kaydet(
  p_kelime text,
  p_sonuc_sayisi integer,
  p_ekran text,
  p_kategori_id text default null
)
returns uuid language plpgsql security definer set search_path = public as $body$
declare
  v_kelime text := left(btrim(lower(coalesce(p_kelime, ''))), 60);
  v_normal text := public._arama_normal(v_kelime);
  v_id uuid;
begin
  if char_length(v_normal) < 2 or p_ekran not in ('ana', 'kategori') then
    return null;
  end if;
  -- Kötüye kullanıma karşı kaba sınır: dakikada 300 kayıttan fazlasını alma.
  if (select count(*) from public.arama_kayitlari where created_at > now() - interval '1 minute') >= 300 then
    return null;
  end if;

  insert into public.arama_kayitlari (kelime, kelime_normal, ekran, kategori_id, sonuc_sayisi)
  values (v_kelime, v_normal, p_ekran, left(p_kategori_id, 60), greatest(0, least(coalesce(p_sonuc_sayisi, 0), 100000)))
  returning id into v_id;
  return v_id;
end;
$body$;
revoke all on function public.arama_kaydet(text, integer, text, text) from public;
grant execute on function public.arama_kaydet(text, integer, text, text) to anon, authenticated;

-- Aramadan sonra ürün açıldı / sepete eklendi. Her arama için ilk ürün saklanır.
-- Yalnızca son 2 saatteki kayıtlar güncellenebilir.
create or replace function public.arama_etkilesim(p_arama_id uuid, p_tur text, p_urun_id uuid)
returns void language plpgsql security definer set search_path = public as $body$
begin
  if p_tur = 'urun_acildi' then
    update public.arama_kayitlari
       set urun_acildi = true,
           acilan_urun_id = coalesce(acilan_urun_id, p_urun_id)
     where id = p_arama_id and created_at > now() - interval '2 hours';
  elsif p_tur = 'sepete_eklendi' then
    update public.arama_kayitlari
       set sepete_eklendi = true,
           sepete_eklenen_urun_id = coalesce(sepete_eklenen_urun_id, p_urun_id)
     where id = p_arama_id and created_at > now() - interval '2 hours';
  end if;
end;
$body$;
revoke all on function public.arama_etkilesim(uuid, text, uuid) from public;
grant execute on function public.arama_etkilesim(uuid, text, uuid) to anon, authenticated;

-- Admin raporu: [başlangıç, bitiş) aralığında kelime bazında özet.
create or replace function public.arama_raporu(p_baslangic timestamptz, p_bitis timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $body$
declare
  v_sonuc jsonb;
begin
  if not public.is_admin() then
    raise exception 'Bu işlem için yetkiniz yok.';
  end if;

  with k as (
    select * from public.arama_kayitlari
     where created_at >= p_baslangic and created_at < p_bitis
  ),
  gruplar as (
    select kelime_normal,
           count(*)                                         as arama,
           count(*) filter (where sonuc_sayisi = 0)         as sonucsuz,
           count(*) filter (where urun_acildi)              as acilan,
           count(*) filter (where sepete_eklendi)           as sepete,
           round(avg(sonuc_sayisi)::numeric, 1)             as ort_sonuc,
           max(created_at)                                  as son_arama
      from k
     group by kelime_normal
  ),
  -- Grubun en sık yazılış biçimi ("Süt" mü "sut" mu)
  yazilis as (
    select distinct on (kelime_normal) kelime_normal, kelime
      from k
     group by kelime_normal, kelime
     order by kelime_normal, count(*) desc, kelime
  ),
  -- Bu kelimeyle arayanların en çok sepete eklediği ürün
  eklenen as (
    select distinct on (k.kelime_normal) k.kelime_normal, p.ad as urun_ad, count(*) as adet
      from k
      join public.products p on p.id = k.sepete_eklenen_urun_id
     group by k.kelime_normal, p.ad
     order by k.kelime_normal, count(*) desc, p.ad
  )
  select jsonb_build_object(
    'ozet', (
      select jsonb_build_object(
        'toplam',        count(*),
        'benzersiz',     count(distinct kelime_normal),
        'sonucsuz',      count(*) filter (where sonuc_sayisi = 0),
        'sonuclu',       count(*) filter (where sonuc_sayisi > 0),
        'sepete',        count(*) filter (where sepete_eklendi),
        'sonuclu_sepete', count(*) filter (where sonuc_sayisi > 0 and sepete_eklendi)
      ) from k
    ),
    'kelimeler', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kelime',        y.kelime,
               'kelime_normal', g.kelime_normal,
               'arama',         g.arama,
               'sonucsuz',      g.sonucsuz,
               'acilan',        g.acilan,
               'sepete',        g.sepete,
               'ort_sonuc',     g.ort_sonuc,
               'son_arama',     g.son_arama,
               'en_cok_eklenen', e.urun_ad,
               'en_cok_eklenen_adet', e.adet
             ) order by g.arama desc, g.kelime_normal)
        from (select * from gruplar order by arama desc, kelime_normal limit 1000) g
        join yazilis y using (kelime_normal)
        left join eklenen e using (kelime_normal)
    ), '[]'::jsonb)
  ) into v_sonuc;

  return v_sonuc;
end;
$body$;
revoke all on function public.arama_raporu(timestamptz, timestamptz) from public, anon;
grant execute on function public.arama_raporu(timestamptz, timestamptz) to authenticated;
