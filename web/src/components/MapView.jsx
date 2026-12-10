import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

function makeIcon(color, size = 15, isUserLocation = false) {
  return L.divIcon({
    className: '',
    html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:3px solid #ffffff;box-shadow:${
      isUserLocation ? '0 0 0 5px rgba(37,99,235,.2), ' : ''
    }0 2px 10px rgba(0,0,0,0.35);"></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function makeClusterIcon(count) {
  const size = count >= 20 ? 40 : count >= 10 ? 34 : 30;
  return L.divIcon({
    className: '',
    html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:#1d4ed8;color:#ffffff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;border:3px solid #ffffff;box-shadow:0 4px 14px rgba(29,78,216,0.4);">${count}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function clusterByGrid(markers, zoom) {
  const cellDegrees = 360 / Math.pow(2, Math.max(zoom, 1)) * 0.25;
  const buckets = new Map();
  const passthrough = [];

  for (const m of markers) {
    if (m.isUserLocation) {
      passthrough.push(m);
      continue;
    }
    const key = `${Math.floor(m.lat / cellDegrees)}:${Math.floor(m.lng / cellDegrees)}`;
    const group = buckets.get(key) || [];
    group.push(m);
    buckets.set(key, group);
  }

  const result = [...passthrough];
  for (const group of buckets.values()) {
    if (group.length === 1) {
      result.push(group[0]);
    } else {
      const lat = group.reduce((sum, item) => sum + item.lat, 0) / group.length;
      const lng = group.reduce((sum, item) => sum + item.lng, 0) / group.length;
      result.push({ isCluster: true, count: group.length, lat, lng, items: group });
    }
  }
  return result;
}

/**
 * Thin React wrapper around Leaflet. Supports optional lightweight zoom-based
 * grid clustering and emits debounced viewport bounds via onBoundsChange.
 */
export default function MapView({
  markers = [],
  center,
  zoom = 13,
  onBoundsChange,
  onMapClick,
  fitToMarkers = false,
  followCenter = false,
  clusterMarkers = false,
  className = '',
  scrollWheelZoom = true,
}) {
  const centerLat = center?.[0];
  const centerLng = center?.[1];
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const markersRef = useRef(markers);
  const clusterRef = useRef(clusterMarkers);
  const boundsCbRef = useRef(onBoundsChange);
  const clickCbRef = useRef(onMapClick);

  useEffect(() => {
    boundsCbRef.current = onBoundsChange;
    clickCbRef.current = onMapClick;
    markersRef.current = markers;
    clusterRef.current = clusterMarkers;
  }, [onBoundsChange, onMapClick, markers, clusterMarkers]);

  const drawMarkers = () => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const currentZoom = map.getZoom();
    const list =
      clusterRef.current && currentZoom < 15
        ? clusterByGrid(markersRef.current, currentZoom)
        : markersRef.current;

    list.forEach((m) => {
      if (m.isCluster) {
        const marker = L.marker([m.lat, m.lng], { icon: makeClusterIcon(m.count) });
        marker.bindTooltip(`${m.count} issues in this area — click to zoom`, { direction: 'top', offset: [0, -10] });
        marker.on('click', () => {
          const bounds = L.latLngBounds(m.items.map((item) => [item.lat, item.lng]));
          map.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
        });
        marker.addTo(layer);
        return;
      }

      const marker = L.marker([m.lat, m.lng], { icon: makeIcon(m.color, m.size, m.isUserLocation) });
      if (m.title) marker.bindTooltip(m.title, { direction: 'top', offset: [0, -8] });
      if (m.onClick) marker.on('click', () => m.onClick(m));
      marker.addTo(layer);
    });
  };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;

    const map = L.map(containerRef.current, {
      zoomControl: true,
      attributionControl: true,
      scrollWheelZoom,
    });
    map.setView(center || [20.5937, 78.9629], zoom);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    map.on('click', (e) => clickCbRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
    map.on('zoomend', drawMarkers);

    let timer;
    map.on('moveend', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const b = map.getBounds();
        boundsCbRef.current?.({
          south: b.getSouth(),
          west: b.getWest(),
          north: b.getNorth(),
          east: b.getEast(),
        });
      }, 350);
    });

    return () => {
      clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    drawMarkers();
  }, [markers, clusterMarkers]);

  useEffect(() => {
    if (!mapRef.current || !fitToMarkers || markers.length === 0) return;
    const bounds = L.latLngBounds(markers.map((m) => [m.lat, m.lng]));
    mapRef.current.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitToMarkers, markers.length]);

  useEffect(() => {
    if (mapRef.current && followCenter && centerLat != null && centerLng != null) {
      mapRef.current.setView([centerLat, centerLng], Math.max(mapRef.current.getZoom(), 15), { animate: true });
    }
  }, [centerLat, centerLng, followCenter]);

  return <div ref={containerRef} className={className} />;
}
