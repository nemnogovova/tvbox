import { useEffect, useState } from 'react';
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Moon, Sun } from 'lucide-react';

export const WMO: Record<number, [string, typeof Sun]> = {
  0: ['Ясно', Sun],
  1: ['Преимущественно ясно', CloudSun],
  2: ['Переменная облачность', CloudSun],
  3: ['Пасмурно', Cloud],
  45: ['Туман', CloudFog],
  48: ['Изморозь', CloudFog],
  51: ['Морось', CloudDrizzle],
  53: ['Морось', CloudDrizzle],
  55: ['Сильная морось', CloudDrizzle],
  61: ['Небольшой дождь', CloudRain],
  63: ['Дождь', CloudRain],
  65: ['Ливень', CloudRain],
  71: ['Небольшой снег', CloudSnow],
  73: ['Снег', CloudSnow],
  75: ['Снегопад', CloudSnow],
  80: ['Ливневый дождь', CloudRain],
  81: ['Ливни', CloudRain],
  82: ['Сильные ливни', CloudRain],
  85: ['Снегопад', CloudSnow],
  86: ['Сильный снегопад', CloudSnow],
  95: ['Гроза', CloudLightning],
  96: ['Гроза с градом', CloudLightning],
  99: ['Гроза с градом', CloudLightning],
};

export interface Weather {
  place: string;
  temp: number;
  code: number;
  wind: number;
  humidity: number;
  isDay: boolean;
  max: number;
  min: number;
}

export function weatherIcon(w: Pick<Weather, 'code' | 'isDay'>): typeof Sun {
  const Icon0 = (WMO[w.code] || ['', Cloud])[1];
  return !w.isDay && (w.code === 0 || w.code === 1) ? Moon : Icon0;
}

export const weatherLabel = (code: number) => (WMO[code] || [''])[0];

/**
 * The home screen comes back after every film and screensaver: the forecast is kept for a while
 * instead of being asked again each time (the free weather service limits requests).
 */
const cache = new Map<string, { at: number; w: Weather }>();
const TTL = 20 * 60 * 1000;

export function useWeather(city: string): Weather | null {
  const [w, setW] = useState<Weather | null>(cache.get(city)?.w ?? null);
  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const c = cache.get(city);
      if (c && Date.now() - c.at < TTL) {
        if (!cancelled) setW(c.w);
        return;
      }
      try {
        const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=ru&name=${encodeURIComponent(city || 'Belgrade')}`)).json();
        const r = g.results?.[0];
        if (!r) throw new Error('city');
        const f = await (
          await fetch(
            `https://api.open-meteo.com/v1/forecast?latitude=${r.latitude}&longitude=${r.longitude}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,is_day&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto`,
          )
        ).json();
        const data: Weather = {
          place: r.name,
          temp: f.current.temperature_2m,
          code: f.current.weather_code,
          wind: f.current.wind_speed_10m,
          humidity: f.current.relative_humidity_2m,
          isDay: !!f.current.is_day,
          max: f.daily.temperature_2m_max[0],
          min: f.daily.temperature_2m_min[0],
        };
        cache.set(city, { at: Date.now(), w: data });
        if (!cancelled) setW(data);
      } catch {
        // the network may come up a bit later (after boot): try again soon
        if (!cancelled) retry = setTimeout(() => void load(), 60_000);
      }
    };
    void load();
    const t = setInterval(load, TTL);
    return () => {
      cancelled = true;
      clearInterval(t);
      clearTimeout(retry);
    };
  }, [city]);
  return w;
}
