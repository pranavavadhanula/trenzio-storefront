import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import {
  ContactShadows,
  Line,
  OrbitControls,
  RoundedBox,
  Sparkles,
} from '@react-three/drei';
import type { Product } from '../../types';

const BRASS = '#b19a76';
const CREAM = '#efe7da';
const CREAM_LIGHT = '#f7f2e9';
const CREAM_DARK = '#e2d8c8';
const INTERIOR = '#e9dfd0';
const FLOOR = '#e6ddcf';
const WALL = '#f1ebe1';
const WALNUT = '#76543b';
const WALNUT_PANEL = '#856344';
const WALNUT_TRIM = '#60432f';

/** One small shared albedo texture gives the wooden parts quiet, directional grain. */
function createWoodGrainTexture() {
  const width = 512;
  const height = 256;
  const pixels = new Uint8Array(width * height * 4);
  const fract = (value: number) => value - Math.floor(value);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const warp = 2.8 * Math.sin(x * 0.019) + 1.6 * Math.sin(x * 0.047);
      const grainY = y + warp;
      const fibers =
        Math.sin(grainY * 0.19) * 2.8 +
        Math.sin(grainY * 0.067 + Math.sin(x * 0.012) * 1.7) * 2.1 +
        Math.sin(grainY * 0.031 + Math.sin(x * 0.006) * 2.4) * 1.6;
      const fineNoise = (fract(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) - 0.5) * 3.4;
      const pores = Math.pow(Math.max(0, Math.sin(grainY * 0.43 + Math.sin(x * 0.025))), 18) * -7;
      const value = THREE.MathUtils.clamp(Math.round(220 + fibers + fineNoise + pores), 198, 240);
      const offset = (y * width + x) * 4;
      pixels[offset] = value;
      pixels[offset + 1] = Math.round(value * 0.97);
      pixels[offset + 2] = Math.round(value * 0.92);
      pixels[offset + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

const WALNUT_GRAIN_TEXTURE = createWoodGrainTexture();

const FALLBACK_COLORS = [
  '#c8b7a1',
  '#8f8374',
  '#d9cdbb',
  '#a6a99b',
  '#6f6a62',
  '#e7ddd0',
  '#b9a58d',
  '#9aa3a6',
];

// The physical wardrobe is procedural, so its dimensions are known and can be
// validated against the real geometry with a bounding-box measurement.
// Upper doors sit cleanly above the waist shelf divider (Y = 0.70), pivot at
// ±1.68, Z = 0.78, and swing 1.75 rad so they clear the side walls and never
// overlap or collide with the lower drawers.
const DOOR_PIVOT_X = 1.68;
const DOOR_PIVOT_Z = 0.78;
const DOOR_WIDTH = 1.62;
const DOOR_HEIGHT = 2.48;
const DOOR_CENTER_Y = 1.95;
const DOOR_CENTER_OFFSET = 0.83;
const DOOR_OPEN_ANGLE = 1.75;
const OPEN_DOOR_HALF_WIDTH =
  DOOR_PIVOT_X +
  Math.abs(Math.cos(DOOR_OPEN_ANGLE)) * (DOOR_CENTER_OFFSET + DOOR_WIDTH / 2 + 0.03) +
  0.06;
const OPEN_DOOR_NEAR_Z =
  DOOR_PIVOT_Z +
  Math.abs(Math.sin(DOOR_OPEN_ANGLE)) * (DOOR_CENTER_OFFSET + DOOR_WIDTH / 2 + 0.03) +
  0.05;
const OPEN_DOOR_TOP_Y = DOOR_CENTER_Y + DOOR_HEIGHT / 2;
const OPEN_DOOR_BOTTOM_Y = DOOR_CENTER_Y - DOOR_HEIGHT / 2;

// Lower drawers sit side by side beneath the shelf divider in their own bay
// (Y = 0.22..0.65), separated by a center mullion. Each drawer slides out along
// +Z independently below the upper doors so doors and drawers never intersect.
const DRAWER_X = 0.83;
const DRAWER_WIDTH = 1.54;
const DRAWER_HEIGHT = 0.39;
const DRAWER_Y = 0.435;
const DRAWER_FRONT_Z = 0.74;
const DRAWER_TRAVEL = 0.58;
const DRAWER_BOX_WIDTH = DRAWER_WIDTH - 0.1;
const DRAWER_BOX_DEPTH = 0.9;
const DRAWER_BOX_Z = DRAWER_FRONT_Z - 0.025 - DRAWER_BOX_DEPTH / 2;
const OPEN_DRAWER_NEAR_Z = DRAWER_FRONT_Z + DRAWER_TRAVEL + 0.08;

const INITIAL_SHOWCASE_AZIMUTH = 0.24; // ~14° subtle 3/4 view so 3D depth reads on load
const AUTO_ROTATE_SPEED = 0.11; // rad/s (~6.3°/s smooth, calm turntable showcase)
const AUTO_ROTATE_MAX_SWEEP = 0.58; // ±33° showcase arc keeps front doors & drawers clickable
const INTERACTION_IDLE_RESUME_MS = 2800;

// Each entry is a slab of the wardrobe at a given depth. Fitting every slab,
// including the doors at their open position, keeps the whole object inside the
// safe area in both the closed and open states.
type FitPlane = {
  z: number;
  topY: number;
  bottomY: number;
  halfWidth: number;
};

type WardrobeBounds = {
  centerX: number;
  centerZ: number;
  centerY: number;
  planes: FitPlane[];
};

const FALLBACK_BOUNDS: WardrobeBounds = {
  centerX: 0,
  centerZ: 0,
  centerY: 1.68,
  planes: [
    { z: 0.9, topY: 3.32, bottomY: 0, halfWidth: 1.81 },
    {
      z: OPEN_DOOR_NEAR_Z,
      topY: OPEN_DOOR_TOP_Y,
      bottomY: OPEN_DOOR_BOTTOM_Y,
      halfWidth: OPEN_DOOR_HALF_WIDTH,
    },
    {
      z: OPEN_DRAWER_NEAR_Z,
      topY: DRAWER_Y + DRAWER_HEIGHT / 2,
      bottomY: 0,
      halfWidth: 1.81,
    },
  ],
};

function safeColor(product: Product, index: number) {
  const raw = product.colors?.find((color) => color.hex)?.hex;
  if (raw && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw.trim())) {
    return raw.trim();
  }
  return FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

function extrudeShape(shape: THREE.Shape) {
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.045,
    steps: 1,
    curveSegments: 8,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.012,
    bevelSegments: 2,
  });
  geometry.center();
  geometry.computeVertexNormals();
  return geometry;
}

const TOP_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.09, 0.37);
  shape.lineTo(-0.2, 0.36);
  shape.lineTo(-0.32, 0.12);
  shape.quadraticCurveTo(-0.34, 0.07, -0.29, 0.03);
  shape.lineTo(-0.24, 0.07);
  shape.lineTo(-0.2, 0.16);
  shape.lineTo(-0.2, -0.42);
  shape.quadraticCurveTo(-0.2, -0.45, -0.17, -0.45);
  shape.lineTo(0.17, -0.45);
  shape.quadraticCurveTo(0.2, -0.45, 0.2, -0.42);
  shape.lineTo(0.2, 0.16);
  shape.lineTo(0.24, 0.07);
  shape.lineTo(0.29, 0.03);
  shape.quadraticCurveTo(0.34, 0.07, 0.32, 0.12);
  shape.lineTo(0.2, 0.36);
  shape.lineTo(0.09, 0.37);
  shape.quadraticCurveTo(0, 0.29, -0.09, 0.37);
  return extrudeShape(shape);
})();

const DRESS_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.09, 0.37);
  shape.lineTo(-0.19, 0.36);
  shape.lineTo(-0.3, 0.14);
  shape.lineTo(-0.22, 0.06);
  shape.lineTo(-0.2, 0.16);
  shape.lineTo(-0.25, -0.47);
  shape.quadraticCurveTo(0, -0.5, 0.25, -0.47);
  shape.lineTo(0.2, 0.16);
  shape.lineTo(0.22, 0.06);
  shape.lineTo(0.3, 0.14);
  shape.lineTo(0.19, 0.36);
  shape.lineTo(0.09, 0.37);
  shape.quadraticCurveTo(0, 0.29, -0.09, 0.37);
  return extrudeShape(shape);
})();

const PANTS_GEOMETRY = (() => {
  const shape = new THREE.Shape();
  shape.moveTo(-0.17, 0.4);
  shape.lineTo(0.17, 0.4);
  shape.lineTo(0.2, -0.02);
  shape.lineTo(0.16, -0.46);
  shape.lineTo(0.03, -0.46);
  shape.lineTo(0.005, -0.04);
  shape.lineTo(-0.005, -0.04);
  shape.lineTo(-0.03, -0.46);
  shape.lineTo(-0.16, -0.46);
  shape.lineTo(-0.2, -0.02);
  shape.closePath();
  return extrudeShape(shape);
})();

function geometryFor(product: Product) {
  if (product.category === 'Pants') return PANTS_GEOMETRY;
  if (product.category === 'Traditional' || product.gender === 'Women') {
    return product.name.toLowerCase().includes('dress') ||
      product.name.toLowerCase().includes('gown') ||
      product.category === 'Traditional'
      ? DRESS_GEOMETRY
      : TOP_GEOMETRY;
  }
  return TOP_GEOMETRY;
}

function Hanger() {
  const railY = 2.1;
  return (
    <group>
      {/* Hook looped over the brass rail */}
      <mesh position={[0, railY + 0.045, 0]} rotation={[0, Math.PI / 2, 0]}>
        <torusGeometry args={[0.045, 0.006, 6, 18, Math.PI * 1.35]} />
        <meshStandardMaterial color={BRASS} metalness={0.9} roughness={0.28} />
      </mesh>
      <mesh position={[0, railY - 0.04, 0]}>
        <cylinderGeometry args={[0.006, 0.006, 0.12, 6]} />
        <meshStandardMaterial color={BRASS} metalness={0.9} roughness={0.28} />
      </mesh>
      {/* Slim wooden hanger */}
      <Line
        points={[
          [-0.2, railY - 0.16, 0],
          [0, railY - 0.1, 0],
          [0.2, railY - 0.16, 0],
        ]}
        color="#c4ad88"
        lineWidth={1.6}
      />
      <Line
        points={[
          [-0.2, railY - 0.16, 0],
          [0.2, railY - 0.16, 0],
        ]}
        color="#c4ad88"
        lineWidth={1.6}
      />
    </group>
  );
}

type ItemProps = {
  product: Product;
  index: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  setCursor: (cursor: string) => void;
  onHoverInteractive: (hovering: boolean) => void;
  onInteract: () => void;
};

function HangingGarment({
  product,
  index,
  position,
  selected,
  onSelect,
  onHover,
  setCursor,
  onHoverInteractive,
  onInteract,
}: ItemProps & { position: [number, number, number] }) {
  const group = useRef<THREE.Group>(null);
  const [hovered, setHovered] = useState(false);
  const color = safeColor(product, index);
  const geometry = geometryFor(product);

  useFrame((_, delta) => {
    if (!group.current) return;
    const target = hovered || selected ? 1.05 : 1;
    group.current.scale.x = THREE.MathUtils.damp(group.current.scale.x, target, 8, delta);
    group.current.scale.y = THREE.MathUtils.damp(group.current.scale.y, target, 8, delta);
    group.current.scale.z = THREE.MathUtils.damp(group.current.scale.z, target, 8, delta);
  });

  const activate = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 8) return;
    onInteract();
    onSelect(product.id);
  };

  return (
    <group position={position}>
      <Hanger />
      <group ref={group} position={[0, 1.52, 0]}>
        <mesh
          geometry={geometry}
          castShadow
          onClick={activate}
          onPointerOver={(event) => {
            event.stopPropagation();
            if (event.pointerType === 'touch') return;
            setHovered(true);
            setCursor('pointer');
            onHoverInteractive(true);
            onHover(product.id);
          }}
          onPointerOut={() => {
            setHovered(false);
            setCursor('');
            onHoverInteractive(false);
            onHover(null);
          }}
        >
          <meshStandardMaterial
            color={color}
            roughness={0.86}
            metalness={0.02}
            side={THREE.DoubleSide}
            emissive={selected ? '#b19a76' : hovered ? '#8a7458' : '#000000'}
            emissiveIntensity={selected ? 0.28 : hovered ? 0.16 : 0}
          />
        </mesh>
      </group>
    </group>
  );
}

function FoldedGarment({
  product,
  index,
  position,
  selected,
  onSelect,
  onHover,
  setCursor,
  onHoverInteractive,
  onInteract,
}: ItemProps & { position: [number, number, number] }) {
  const color = safeColor(product, index);
  const [hovered, setHovered] = useState(false);
  const group = useRef<THREE.Group>(null);

  useFrame((_, delta) => {
    if (!group.current) return;
    const target = hovered || selected ? 1.06 : 1;
    group.current.scale.x = THREE.MathUtils.damp(group.current.scale.x, target, 8, delta);
    group.current.scale.y = THREE.MathUtils.damp(group.current.scale.y, target, 8, delta);
    group.current.scale.z = THREE.MathUtils.damp(group.current.scale.z, target, 8, delta);
  });

  const activate = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 8) return;
    onInteract();
    onSelect(product.id);
  };

  return (
    <group ref={group} position={position}>
      {[0, 1, 2].map((layer) => (
        <RoundedBox
          key={layer}
          args={[0.36, 0.055, 0.3]}
          radius={0.014}
          smoothness={3}
          position={[layer === 1 ? 0.012 : 0, 0.035 + layer * 0.052, layer === 2 ? 0.008 : 0]}
          rotation={[0, layer === 1 ? 0.04 : layer === 2 ? -0.03 : 0, 0]}
          castShadow
        >
          <meshStandardMaterial
            color={color}
            roughness={0.9}
            metalness={0.02}
            emissive={selected ? '#b19a76' : '#000000'}
            emissiveIntensity={selected ? 0.24 : 0}
          />
        </RoundedBox>
      ))}
      <mesh
        position={[0, 0.1, 0]}
        onClick={activate}
        onPointerOver={(event) => {
          event.stopPropagation();
          if (event.pointerType === 'touch') return;
          setHovered(true);
          setCursor('pointer');
          onHoverInteractive(true);
          onHover(product.id);
        }}
        onPointerOut={() => {
          setHovered(false);
          setCursor('');
          onHoverInteractive(false);
          onHover(null);
        }}
      >
        <boxGeometry args={[0.42, 0.26, 0.36]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </group>
  );
}

function Door({
  side,
  open,
  onToggle,
  setCursor,
  onHoverInteractive,
  woodTexture,
}: {
  side: -1 | 1;
  open: boolean;
  onToggle: () => void;
  setCursor: (cursor: string) => void;
  onHoverInteractive: (hovering: boolean) => void;
  woodTexture: THREE.Texture;
}) {
  const pivot = useRef<THREE.Group>(null);
  const progress = useRef(open ? 1 : 0);
  const [hovered, setHovered] = useState(false);

  useFrame((_, delta) => {
    const target = open ? 1 : 0;
    progress.current = THREE.MathUtils.damp(
      progress.current,
      target,
      4.4,
      Math.min(delta, 0.06)
    );
    if (pivot.current) {
      pivot.current.rotation.y = side * progress.current * DOOR_OPEN_ANGLE;
    }
  });

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 8) return;
    onToggle();
  };

  const handlePointerOver = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation();
    if (event.pointerType === 'touch') return;
    setHovered(true);
    setCursor('pointer');
    onHoverInteractive(true);
  };

  const handlePointerOut = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation();
    setHovered(false);
    setCursor('');
    onHoverInteractive(false);
  };

  return (
    <group ref={pivot} position={[side * DOOR_PIVOT_X, 0, DOOR_PIVOT_Z]}>
      {/* Attach click/hover to the full upper door group so clicking any slab, trim, or handle toggles smoothly */}
      <group
        name={side === -1 ? 'upper-door-left' : 'upper-door-right'}
        onClick={handleClick}
        onPointerOver={handlePointerOver}
        onPointerOut={handlePointerOut}
      >
        <RoundedBox
          args={[DOOR_WIDTH, DOOR_HEIGHT, 0.07]}
          radius={0.018}
          smoothness={3}
          position={[side * -DOOR_CENTER_OFFSET, DOOR_CENTER_Y, 0]}
          castShadow
        >
          <meshPhysicalMaterial
            map={woodTexture}
            color={hovered ? '#86684c' : WALNUT}
            roughness={0.42}
            metalness={0.02}
            clearcoat={0.16}
            clearcoatRoughness={0.36}
          />
        </RoundedBox>

        {/* Recessed panel and inner trim centered to the upper door */}
        <RoundedBox
          args={[1.34, 2.02, 0.035]}
          radius={0.012}
          smoothness={3}
          position={[side * -DOOR_CENTER_OFFSET, DOOR_CENTER_Y, 0.045]}
        >
          <meshPhysicalMaterial
            map={woodTexture}
            color={hovered ? '#967452' : WALNUT_PANEL}
            roughness={0.46}
            metalness={0.015}
            clearcoat={0.12}
            clearcoatRoughness={0.4}
          />
        </RoundedBox>
        <RoundedBox
          args={[1.18, 1.86, 0.02]}
          radius={0.008}
          smoothness={2}
          position={[side * -DOOR_CENTER_OFFSET, DOOR_CENTER_Y, 0.062]}
        >
          <meshPhysicalMaterial map={woodTexture} color={WALNUT_TRIM} roughness={0.48} clearcoat={0.1} clearcoatRoughness={0.42} />
        </RoundedBox>

        {/* Brass pull */}
        <mesh position={[side * -1.5, 1.72, 0.11]}>
          <cylinderGeometry args={[0.016, 0.016, 0.48, 10]} />
          <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
        </mesh>
        {[1.48, 1.96].map((y) => (
          <mesh key={y} position={[side * -1.5, y, 0.075]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.011, 0.011, 0.07, 8]} />
            <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

function Drawer({
  name,
  x,
  open,
  onToggle,
  setCursor,
  onHoverInteractive,
  woodTexture,
}: {
  name: string;
  x: number;
  open: boolean;
  onToggle: () => void;
  setCursor: (cursor: string) => void;
  onHoverInteractive: (hovering: boolean) => void;
  woodTexture: THREE.Texture;
}) {
  const drawer = useRef<THREE.Group>(null);
  const progress = useRef(open ? 1 : 0);
  const [hovered, setHovered] = useState(false);

  useFrame((_, delta) => {
    progress.current = THREE.MathUtils.damp(
      progress.current,
      open ? 1 : 0,
      5.2,
      Math.min(delta, 0.06)
    );
    if (drawer.current) {
      drawer.current.position.z = progress.current * DRAWER_TRAVEL;
    }
  });

  const activate = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 8) return;
    onToggle();
  };

  const onPointerOver = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation();
    if (event.pointerType === 'touch') return;
    setHovered(true);
    setCursor('pointer');
    onHoverInteractive(true);
  };

  const onPointerOut = (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation();
    setHovered(false);
    setCursor('');
    onHoverInteractive(false);
  };

  return (
    <group
      ref={drawer}
      name={name}
      position={[x, DRAWER_Y, 0]}
      onClick={activate}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
    >
      {/* Complete 5-sided drawer box (bottom, sides, back, interior linen bed) sliding strictly along +Z */}
      <mesh position={[0, -0.145, DRAWER_BOX_Z]} castShadow>
        <boxGeometry args={[DRAWER_BOX_WIDTH, 0.04, DRAWER_BOX_DEPTH]} />
        <meshStandardMaterial map={woodTexture} color={WALNUT_TRIM} roughness={0.5} />
      </mesh>
      <mesh position={[0, -0.118, DRAWER_BOX_Z]}>
        <boxGeometry args={[DRAWER_BOX_WIDTH - 0.1, 0.014, DRAWER_BOX_DEPTH - 0.08]} />
        <meshStandardMaterial color="#dfd4c2" roughness={0.92} />
      </mesh>
      {/* Folded atelier accessory accent inside each drawer */}
      <RoundedBox
        args={[0.48, 0.055, 0.34]}
        radius={0.012}
        smoothness={2}
        position={[-0.3, -0.082, DRAWER_BOX_Z + 0.05]}
      >
        <meshStandardMaterial color="#c8b7a1" roughness={0.88} />
      </RoundedBox>
      <RoundedBox
        args={[0.44, 0.048, 0.32]}
        radius={0.012}
        smoothness={2}
        position={[0.3, -0.085, DRAWER_BOX_Z + 0.06]}
      >
        <meshStandardMaterial color="#8f8374" roughness={0.88} />
      </RoundedBox>
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * (DRAWER_BOX_WIDTH / 2 - 0.02), -0.02, DRAWER_BOX_Z]} castShadow>
          <boxGeometry args={[0.04, DRAWER_HEIGHT - 0.1, DRAWER_BOX_DEPTH]} />
          <meshStandardMaterial map={woodTexture} color={WALNUT} roughness={0.48} />
        </mesh>
      ))}
      <mesh position={[0, -0.02, DRAWER_BOX_Z - DRAWER_BOX_DEPTH / 2 + 0.02]} castShadow>
        <boxGeometry args={[DRAWER_BOX_WIDTH - 0.08, DRAWER_HEIGHT - 0.1, 0.04]} />
        <meshStandardMaterial map={woodTexture} color={WALNUT_TRIM} roughness={0.5} />
      </mesh>

      {/* Drawer front panel + recessed accent */}
      <RoundedBox
        args={[DRAWER_WIDTH, DRAWER_HEIGHT, 0.05]}
        radius={0.012}
        smoothness={2}
        position={[0, 0, DRAWER_FRONT_Z]}
        castShadow
      >
        <meshPhysicalMaterial map={woodTexture} color={hovered ? '#86684c' : WALNUT} roughness={0.4} metalness={0.015} clearcoat={0.15} clearcoatRoughness={0.36} />
      </RoundedBox>
      <RoundedBox
        args={[DRAWER_WIDTH - 0.18, DRAWER_HEIGHT - 0.12, 0.015]}
        radius={0.008}
        smoothness={2}
        position={[0, 0, DRAWER_FRONT_Z + 0.025]}
      >
        <meshPhysicalMaterial map={woodTexture} color={hovered ? '#967452' : WALNUT_PANEL} roughness={0.45} metalness={0.015} clearcoat={0.1} clearcoatRoughness={0.4} />
      </RoundedBox>

      {/* Brushed brass drawer pull + standoffs */}
      <mesh position={[0, 0, DRAWER_FRONT_Z + 0.065]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.012, 0.012, 0.3, 10]} />
        <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
      </mesh>
      {[-0.1, 0.1].map((hx) => (
        <mesh key={hx} position={[hx, 0, DRAWER_FRONT_Z + 0.045]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.008, 0.008, 0.04, 8]} />
          <meshStandardMaterial color={BRASS} metalness={0.92} roughness={0.24} />
        </mesh>
      ))}
    </group>
  );
}

function WardrobeFrame({
  onToggleCarcass,
  leftDrawerOpen,
  onToggleLeftDrawer,
  rightDrawerOpen,
  onToggleRightDrawer,
  setCursor,
  onHoverInteractive,
  woodTexture,
}: {
  onToggleCarcass: () => void;
  leftDrawerOpen: boolean;
  onToggleLeftDrawer: () => void;
  rightDrawerOpen: boolean;
  onToggleRightDrawer: () => void;
  setCursor: (cursor: string) => void;
  onHoverInteractive: (hovering: boolean) => void;
  woodTexture: THREE.Texture;
}) {
  const handleCarcassClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    if (event.delta > 8) return;
    onToggleCarcass();
  };

  return (
    <group>
      {/* Interactive exterior carcass (plinth, cornice, side walls, back panel) opens/closes the wardrobe doors */}
      <group
        name="wardrobe-carcass"
        onClick={handleCarcassClick}
        onPointerOver={(event) => {
          event.stopPropagation();
          if (event.pointerType === 'touch') return;
          setCursor('pointer');
          onHoverInteractive(true);
        }}
        onPointerOut={() => {
          setCursor('');
          onHoverInteractive(false);
        }}
      >
        {/* Plinth and cornice */}
        <RoundedBox args={[3.58, 0.16, 1.66]} radius={0.03} smoothness={3} position={[0, 0.08, 0]} castShadow>
          <meshPhysicalMaterial map={woodTexture} color={WALNUT_TRIM} roughness={0.46} metalness={0.015} clearcoat={0.12} clearcoatRoughness={0.4} />
        </RoundedBox>
        <RoundedBox args={[3.62, 0.12, 1.7]} radius={0.028} smoothness={3} position={[0, 3.26, 0]} castShadow>
          <meshPhysicalMaterial map={woodTexture} color={WALNUT} roughness={0.4} metalness={0.02} clearcoat={0.16} clearcoatRoughness={0.36} />
        </RoundedBox>

        {/* Side walls */}
        {[-1.68, 1.68].map((x) => (
          <RoundedBox
            key={x}
            args={[0.1, 3.12, 1.54]}
            radius={0.02}
            smoothness={3}
            position={[x, 1.7, 0]}
            castShadow
          >
            <meshPhysicalMaterial map={woodTexture} color={WALNUT} roughness={0.44} metalness={0.015} clearcoat={0.12} clearcoatRoughness={0.4} />
          </RoundedBox>
        ))}

        {/* Back wall & top/bottom interior decks */}
        <RoundedBox args={[3.26, 3.12, 0.08]} radius={0.015} smoothness={2} position={[0, 1.7, -0.73]}>
          <meshStandardMaterial color={INTERIOR} roughness={0.88} metalness={0.01} />
        </RoundedBox>
        <RoundedBox args={[3.26, 0.06, 1.46]} radius={0.012} smoothness={2} position={[0, 0.19, 0]}>
          <meshStandardMaterial map={woodTexture} color={WALNUT_TRIM} roughness={0.5} />
        </RoundedBox>
        <RoundedBox args={[3.26, 0.05, 1.46]} radius={0.01} smoothness={2} position={[0, 3.165, 0]}>
          <meshStandardMaterial map={woodTexture} color={WALNUT_PANEL} roughness={0.48} />
        </RoundedBox>

        {/* Fluted back panel */}
        {[-1.02, -0.34, 0.34, 1.02].map((x, index) => (
          <mesh key={x} position={[x, 1.72, -0.675]}>
            <boxGeometry args={[0.5, 2.7, 0.018]} />
            <meshStandardMaterial color={index % 2 === 0 ? '#e6dbc9' : '#e9dfd0'} roughness={0.92} />
          </mesh>
        ))}

        {/* Architectural center mullion dividing left and right lower drawer bays */}
        <mesh position={[0, 0.435, 0.01]} castShadow>
          <boxGeometry args={[0.06, 0.43, 1.4]} />
          <meshStandardMaterial map={woodTexture} color={WALNUT_TRIM} roughness={0.48} />
        </mesh>

        {/* Main interior divider shelf separating upper doors and lower drawers */}
        <RoundedBox args={[3.26, 0.05, 1.42]} radius={0.01} smoothness={2} position={[0, 0.675, 0.02]} castShadow>
          <meshPhysicalMaterial map={woodTexture} color={WALNUT_PANEL} roughness={0.46} metalness={0.015} clearcoat={0.1} clearcoatRoughness={0.42} />
        </RoundedBox>
        <mesh position={[0, 0.675, 0.74]}>
          <boxGeometry args={[3.24, 0.045, 0.022]} />
          <meshStandardMaterial color={BRASS} metalness={0.85} roughness={0.32} />
        </mesh>

        {/* Upper interior storage shelf above hanging rail */}
        <RoundedBox args={[3.26, 0.045, 0.74]} radius={0.01} smoothness={2} position={[0, 2.58, -0.32]} castShadow>
          <meshPhysicalMaterial map={woodTexture} color={WALNUT_PANEL} roughness={0.46} metalness={0.015} clearcoat={0.1} clearcoatRoughness={0.42} />
        </RoundedBox>
        <mesh position={[0, 2.575, 0.055]}>
          <boxGeometry args={[3.24, 0.03, 0.018]} />
          <meshStandardMaterial color={BRASS} metalness={0.85} roughness={0.32} />
        </mesh>
        {/* Minimal linen archive boxes on the upper shelf */}
        {[-0.95, 0.95].map((bx, idx) => (
          <RoundedBox
            key={bx}
            args={[0.64, 0.24, 0.44]}
            radius={0.016}
            smoothness={2}
            position={[bx, 2.725, -0.34]}
            castShadow
          >
            <meshStandardMaterial color={idx === 0 ? '#dfd3c1' : '#d5c7b2'} roughness={0.88} />
          </RoundedBox>
        ))}

        {/* Hanging rail */}
        <mesh position={[0, 2.1, -0.27]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.017, 0.017, 2.72, 12]} />
          <meshStandardMaterial color={BRASS} metalness={0.94} roughness={0.22} />
        </mesh>
        {[-1.4, 1.4].map((x) => (
          <mesh key={x} position={[x, 2.1, -0.27]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.014, 0.014, 0.16, 8]} />
            <meshStandardMaterial color={BRASS} metalness={0.94} roughness={0.22} />
          </mesh>
        ))}

        {/* Soft interior lighting bars */}
        {[-1.1, 1.1].map((x) => (
          <mesh key={x} position={[x, 3.12, 0.1]}>
            <boxGeometry args={[0.8, 0.018, 0.05]} />
            <meshStandardMaterial color="#fff3dd" emissive="#ffdfae" emissiveIntensity={2.4} />
          </mesh>
        ))}
      </group>

      {/* Independent Lower Drawers (Left & Right) positioned below the upper doors */}
      <Drawer
        name="lower-drawer-left"
        x={-DRAWER_X}
        open={leftDrawerOpen}
        onToggle={onToggleLeftDrawer}
        setCursor={setCursor}
        onHoverInteractive={onHoverInteractive}
        woodTexture={woodTexture}
      />
      <Drawer
        name="lower-drawer-right"
        x={DRAWER_X}
        open={rightDrawerOpen}
        onToggle={onToggleRightDrawer}
        setCursor={setCursor}
        onHoverInteractive={onHoverInteractive}
        woodTexture={woodTexture}
      />
    </group>
  );
}

/**
 * Wraps the shell and upper doors, measures the real bounding box once mounted,
 * and reports it upward so the camera fit uses actual geometry rather than guesses.
 */
function WardrobeShell({
  open,
  onToggleOpen,
  leftDrawerOpen,
  onToggleLeftDrawer,
  rightDrawerOpen,
  onToggleRightDrawer,
  setCursor,
  onHoverInteractive,
  onMeasured,
  woodTexture,
}: {
  open: boolean;
  onToggleOpen: () => void;
  leftDrawerOpen: boolean;
  onToggleLeftDrawer: () => void;
  rightDrawerOpen: boolean;
  onToggleRightDrawer: () => void;
  setCursor: (cursor: string) => void;
  onHoverInteractive: (hovering: boolean) => void;
  onMeasured: (bounds: WardrobeBounds) => void;
  woodTexture: THREE.Texture;
}) {
  const shell = useRef<THREE.Group>(null);

  useEffect(() => {
    const node = shell.current;
    if (!node) return;

    const box = new THREE.Box3().setFromObject(node);
    if (box.isEmpty()) return;

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    if (!Number.isFinite(size.x) || size.x <= 0 || size.y <= 0) return;

    const frameHalfWidth = Math.max(size.x / 2, 0.1);

    onMeasured({
      centerX: center.x,
      centerZ: 0,
      centerY: center.y,
      planes: [
        // Closed shell: the front of the frame & drawers.
        {
          z: 0.9,
          topY: box.max.y,
          bottomY: box.min.y,
          halfWidth: frameHalfWidth,
        },
        // Upper doors fully open: they swing forward & outward.
        {
          z: OPEN_DOOR_NEAR_Z,
          topY: OPEN_DOOR_TOP_Y,
          bottomY: OPEN_DOOR_BOTTOM_Y,
          halfWidth: OPEN_DOOR_HALF_WIDTH,
        },
        // Lower drawers slid fully out along +Z.
        {
          z: OPEN_DRAWER_NEAR_Z,
          topY: DRAWER_Y + DRAWER_HEIGHT / 2,
          bottomY: box.min.y,
          halfWidth: frameHalfWidth,
        },
      ],
    });
  }, [onMeasured]);

  return (
    <group ref={shell}>
      <WardrobeFrame
        onToggleCarcass={onToggleOpen}
        leftDrawerOpen={leftDrawerOpen}
        onToggleLeftDrawer={onToggleLeftDrawer}
        rightDrawerOpen={rightDrawerOpen}
        onToggleRightDrawer={onToggleRightDrawer}
        setCursor={setCursor}
        onHoverInteractive={onHoverInteractive}
        woodTexture={woodTexture}
      />
      <Door
        side={-1}
        open={open}
        onToggle={onToggleOpen}
        setCursor={setCursor}
        onHoverInteractive={onHoverInteractive}
        woodTexture={woodTexture}
      />
      <Door
        side={1}
        open={open}
        onToggle={onToggleOpen}
        setCursor={setCursor}
        onHoverInteractive={onHoverInteractive}
        woodTexture={woodTexture}
      />
    </group>
  );
}

type OrbitLike = {
  target: THREE.Vector3;
  minDistance: number;
  maxDistance: number;
  update: () => void;
};

type CameraRigProps = {
  bounds: WardrobeBounds;
  topInset: number;
  bottomInset: number;
};

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Frames the whole wardrobe from its measured bounds instead of hardcoded
 * positions. Each slab of the model (closed shell, swing-out upper doors, and
 * slid-out lower drawers) is tested at its own depth, so the fit is valid at
 * every aspect ratio. Preserves the active orbit azimuth/polar angle after the
 * first mount so resizing never snaps the camera back to center.
 */
function CameraRig({ bounds, topInset, bottomInset }: CameraRigProps) {
  const { camera, size, scene } = useThree();
  const controls = useThree((state) => state.controls) as unknown as OrbitLike | null;
  const hasPlacedRef = useRef(false);
  const hasBoundControlsRef = useRef(false);
  const previousTargetRef = useRef(new THREE.Vector3(0, bounds.centerY, 0));

  useEffect(() => {
    const perspective = camera as THREE.PerspectiveCamera;
    const height = Math.max(size.height, 1);
    const width = Math.max(size.width, 1);
    const aspect = width / height;

    const vFov = THREE.MathUtils.degToRad(perspective.fov);
    const tanV = Math.tan(vFov / 2);

    const safeTop = THREE.MathUtils.clamp(topInset, 0, height * 0.6);
    const safeBottom = THREE.MathUtils.clamp(bottomInset, 0, height * 0.35);

    const pad = 0.05;
    const ndcX = 1 - pad;
    const ndcTop = 1 - (2 * safeTop) / height - pad;
    const ndcBottom = -1 + (2 * safeBottom) / height + pad;
    const ndcCenterY = (ndcTop + ndcBottom) / 2;

    const corners: THREE.Vector3[] = [];
    for (const plane of bounds.planes) {
      for (const sx of [-1, 1]) {
        for (const y of [plane.topY, plane.bottomY]) {
          corners.push(
            new THREE.Vector3(bounds.centerX + sx * plane.halfWidth, y, plane.z)
          );
        }
      }
    }

    const target = new THREE.Vector3(bounds.centerX, bounds.centerY, bounds.centerZ);
    const probe = new THREE.PerspectiveCamera(perspective.fov, aspect, 0.01, 1000);
    const tilt = 0.075;

    const project = (distance: number) => {
      probe.position.set(
        target.x,
        target.y + Math.sin(tilt) * distance,
        target.z + Math.cos(tilt) * distance
      );
      probe.lookAt(target);
      probe.updateMatrixWorld(true);
      probe.updateProjectionMatrix();

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const corner of corners) {
        const ndc = corner.clone().project(probe);
        minX = Math.min(minX, ndc.x);
        maxX = Math.max(maxX, ndc.x);
        minY = Math.min(minY, ndc.y);
        maxY = Math.max(maxY, ndc.y);
      }
      const fits =
        minX >= -ndcX &&
        maxX <= ndcX &&
        minY >= ndcBottom &&
        maxY <= ndcTop;
      return { fits, minX, maxX, minY, maxY };
    };

    const fitDistance = () => {
      let lo = 3;
      let hi = 60;
      if (!project(hi).fits) return hi;
      for (let i = 0; i < 28; i += 1) {
        const mid = (lo + hi) / 2;
        if (project(mid).fits) hi = mid;
        else lo = mid;
      }
      return hi;
    };

    let distance = 8;
    for (let pass = 0; pass < 4; pass += 1) {
      distance = fitDistance();
      const { minY, maxY } = project(distance);
      const error = (minY + maxY) / 2 - ndcCenterY;
      target.y += error * distance * tanV;
    }
    distance = fitDistance();

    const currentOffset = perspective.position.clone().sub(previousTargetRef.current);
    const spherical = new THREE.Spherical().setFromVector3(currentOffset);
    const useCurrentAngles = hasPlacedRef.current && hasBoundControlsRef.current && currentOffset.lengthSq() > 0.01;
    const desiredTheta = useCurrentAngles ? spherical.theta : INITIAL_SHOWCASE_AZIMUTH;
    const desiredPhi = useCurrentAngles
      ? THREE.MathUtils.clamp(spherical.phi, Math.PI * 0.24, Math.PI * 0.55)
      : Math.PI / 2 - tilt;

    const nextOffset = new THREE.Vector3().setFromSpherical(
      new THREE.Spherical(distance, desiredPhi, desiredTheta)
    );
    perspective.position.copy(target).add(nextOffset);
    perspective.near = Math.max(0.05, distance * 0.02);
    perspective.far = Math.max(60, distance * 5);
    perspective.updateProjectionMatrix();
    perspective.lookAt(target);

    hasPlacedRef.current = true;
    previousTargetRef.current.copy(target);

    const fog = scene.fog;
    if (fog && 'near' in fog && 'far' in fog) {
      fog.near = distance * 1.5;
      fog.far = distance * 4;
    }

    if (controls) {
      hasBoundControlsRef.current = true;
      controls.target.copy(target);
      controls.minDistance = Math.max(2.5, distance * 0.55);
      controls.maxDistance = distance * 1.8;
      controls.update();
    }
  }, [camera, controls, scene, size.width, size.height, topInset, bottomInset, bounds]);

  return null;
}

type SceneProps = {
  products: Product[];
  active: boolean;
  open: boolean;
  onToggleOpen: () => void;
  leftDrawerOpen?: boolean;
  onToggleLeftDrawer?: () => void;
  rightDrawerOpen?: boolean;
  onToggleRightDrawer?: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  onAutoRotateChange?: (rotating: boolean) => void;
  reducedMotion: boolean;
  onReady: () => void;
  onError: (error: Error) => void;
  topInset: number;
  bottomInset: number;
};

function CanvasLifecycle({
  active,
  onReady,
  onError,
}: {
  active: boolean;
  onReady: () => void;
  onError: (error: Error) => void;
}) {
  const reported = useRef(false);
  const { gl, invalidate } = useThree();

  useEffect(() => {
    invalidate();
  }, [active, invalidate]);

  useEffect(() => {
    const canvas = gl?.domElement;
    if (!canvas) return;

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      onError(new Error('3D graphics context was lost. Please retry to restore the wardrobe.'));
    };

    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    return () => {
      canvas.removeEventListener('webglcontextlost', handleContextLost, false);
    };
  }, [gl, onError]);

  useFrame(() => {
    if (reported.current) return;
    reported.current = true;
    onReady();
  });

  return null;
}

/**
 * Lightweight procedural studio reflection map. Avoids heavy HalfFloatType
 * cubemap FBO passes during mount so WebGL initializes rapidly even on
 * software or constrained GPUs.
 */
function StudioEnvironment() {
  const { scene } = useThree();

  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const vertical = ctx.createLinearGradient(0, 0, 0, canvas.height);
    vertical.addColorStop(0, '#fff7ea');
    vertical.addColorStop(0.42, '#f5ede0');
    vertical.addColorStop(0.75, '#ebe1d0');
    vertical.addColorStop(1, '#dfd3c0');
    ctx.fillStyle = vertical;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const warmGlow = ctx.createRadialGradient(28, 22, 2, 28, 22, 26);
    warmGlow.addColorStop(0, 'rgba(255, 236, 208, 0.85)');
    warmGlow.addColorStop(1, 'rgba(255, 236, 208, 0)');
    ctx.fillStyle = warmGlow;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const coolGlow = ctx.createRadialGradient(98, 20, 2, 98, 20, 24);
    coolGlow.addColorStop(0, 'rgba(238, 241, 255, 0.65)');
    coolGlow.addColorStop(1, 'rgba(238, 241, 255, 0)');
    ctx.fillStyle = coolGlow;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Broad, soft studio panels create restrained highlights in the wood's
    // clearcoat without adding extra realtime lights or post-processing.
    const keyStrip = ctx.createLinearGradient(46, 0, 70, 0);
    keyStrip.addColorStop(0, 'rgba(255, 246, 230, 0)');
    keyStrip.addColorStop(0.5, 'rgba(255, 246, 230, 0.68)');
    keyStrip.addColorStop(1, 'rgba(255, 246, 230, 0)');
    ctx.fillStyle = keyStrip;
    ctx.fillRect(46, 0, 24, canvas.height);

    const rimStrip = ctx.createLinearGradient(104, 0, 116, 0);
    rimStrip.addColorStop(0, 'rgba(255, 255, 255, 0)');
    rimStrip.addColorStop(0.5, 'rgba(255, 255, 255, 0.38)');
    rimStrip.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = rimStrip;
    ctx.fillRect(104, 0, 12, canvas.height);

    const envTexture = new THREE.CanvasTexture(canvas);
    envTexture.mapping = THREE.EquirectangularReflectionMapping;
    envTexture.colorSpace = THREE.SRGBColorSpace;
    envTexture.needsUpdate = true;

    const previousEnv = scene.environment;
    const previousIntensity = scene.environmentIntensity;
    scene.environment = envTexture;
    scene.environmentIntensity = 0.84;

    return () => {
      if (scene.environment === envTexture) {
        scene.environment = previousEnv;
        scene.environmentIntensity = previousIntensity;
      }
      envTexture.dispose();
    };
  }, [scene]);

  return null;
}

function ShowcaseOrbitController({
  active,
  reducedMotion,
  isInspecting,
  isHoveringInteractiveRef,
  lastInteractionAtRef,
  onAutoRotateChange,
}: {
  active: boolean;
  reducedMotion: boolean;
  isInspecting: boolean;
  isHoveringInteractiveRef: React.MutableRefObject<boolean>;
  lastInteractionAtRef: React.MutableRefObject<number>;
  onAutoRotateChange?: (rotating: boolean) => void;
}) {
  const { camera, gl } = useThree();
  const controls = useThree((state) => state.controls) as unknown as OrbitLike | null;
  const isOrbitingRef = useRef(false);
  const isPointerDownRef = useRef(false);
  const sweepDirRef = useRef<1 | -1>(1);
  const lastReportedRotateRef = useRef<boolean | null>(null);

  useEffect(() => {
    const dom = gl?.domElement;
    if (!dom) return;

    const handlePointerDown = () => {
      isPointerDownRef.current = true;
      lastInteractionAtRef.current = performance.now();
    };
    const handlePointerUp = () => {
      isPointerDownRef.current = false;
      lastInteractionAtRef.current = performance.now();
    };
    const handleWheel = () => {
      lastInteractionAtRef.current = performance.now();
    };

    dom.addEventListener('pointerdown', handlePointerDown, { passive: true });
    window.addEventListener('pointerup', handlePointerUp, { passive: true });
    window.addEventListener('pointercancel', handlePointerUp, { passive: true });
    dom.addEventListener('wheel', handleWheel, { passive: true });

    return () => {
      dom.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      dom.removeEventListener('wheel', handleWheel);
    };
  }, [gl, lastInteractionAtRef]);

  useFrame((_, delta) => {
    const now = performance.now();
    const recentlyInteracted =
      lastInteractionAtRef.current > 0 &&
      now - lastInteractionAtRef.current < INTERACTION_IDLE_RESUME_MS;

    const shouldRotate =
      active &&
      !reducedMotion &&
      !isOrbitingRef.current &&
      !isPointerDownRef.current &&
      !isHoveringInteractiveRef.current &&
      !isInspecting &&
      !recentlyInteracted;

    if (lastReportedRotateRef.current !== shouldRotate) {
      lastReportedRotateRef.current = shouldRotate;
      onAutoRotateChange?.(shouldRotate);
    }

    if (!shouldRotate || !controls) return;

    const dt = Math.min(delta, 0.05);
    const offset = camera.position.clone().sub(controls.target);
    const theta = Math.atan2(offset.x, offset.z);

    if (theta >= AUTO_ROTATE_MAX_SWEEP) {
      sweepDirRef.current = -1;
    } else if (theta <= -AUTO_ROTATE_MAX_SWEEP) {
      sweepDirRef.current = 1;
    }

    const distToBound =
      sweepDirRef.current === 1
        ? AUTO_ROTATE_MAX_SWEEP - theta
        : theta + AUTO_ROTATE_MAX_SWEEP;
    const speedFactor = distToBound < 0.1 ? Math.max(0.22, distToBound / 0.1) : 1;

    const angleDelta = sweepDirRef.current * AUTO_ROTATE_SPEED * speedFactor * dt;
    offset.applyAxisAngle(WORLD_UP, angleDelta);
    camera.position.copy(controls.target).add(offset);
    camera.lookAt(controls.target);
  }, -2);

  return (
    <OrbitControls
      makeDefault
      enablePan={false}
      enableDamping
      dampingFactor={0.075}
      rotateSpeed={0.7}
      zoomSpeed={0.65}
      minDistance={2.5}
      maxDistance={20}
      minPolarAngle={Math.PI * 0.24}
      maxPolarAngle={Math.PI * 0.55}
      touches={{
        ONE: THREE.TOUCH.ROTATE,
        TWO: THREE.TOUCH.DOLLY_ROTATE,
      }}
      onStart={() => {
        isOrbitingRef.current = true;
        lastInteractionAtRef.current = performance.now();
      }}
      onEnd={() => {
        isOrbitingRef.current = false;
        lastInteractionAtRef.current = performance.now();
      }}
    />
  );
}

export function WardrobeScene({
  products,
  active,
  open,
  onToggleOpen,
  leftDrawerOpen: controlledLeftDrawerOpen,
  onToggleLeftDrawer,
  rightDrawerOpen: controlledRightDrawerOpen,
  onToggleRightDrawer,
  selectedId,
  onSelect,
  onHover,
  onAutoRotateChange,
  reducedMotion,
  onReady,
  onError,
  topInset,
  bottomInset,
}: SceneProps) {
  const [internalLeftDrawerOpen, setInternalLeftDrawerOpen] = useState(false);
  const [internalRightDrawerOpen, setInternalRightDrawerOpen] = useState(false);

  const leftDrawerOpen =
    controlledLeftDrawerOpen !== undefined ? controlledLeftDrawerOpen : internalLeftDrawerOpen;
  const rightDrawerOpen =
    controlledRightDrawerOpen !== undefined ? controlledRightDrawerOpen : internalRightDrawerOpen;

  const isHoverInteractiveRef = useRef(false);
  const lastInteractionAtRef = useRef(0);

  const markInteraction = useCallback(() => {
    lastInteractionAtRef.current = performance.now();
  }, []);

  const handleHoverInteractive = useCallback((hovering: boolean) => {
    isHoverInteractiveRef.current = hovering;
    if (!hovering) {
      lastInteractionAtRef.current = performance.now();
    }
  }, []);

  const handleToggleDoors = useCallback(() => {
    markInteraction();
    onToggleOpen();
  }, [markInteraction, onToggleOpen]);

  const handleToggleLeftDrawer = useCallback(() => {
    markInteraction();
    if (onToggleLeftDrawer) {
      onToggleLeftDrawer();
    } else {
      setInternalLeftDrawerOpen((value) => !value);
    }
  }, [markInteraction, onToggleLeftDrawer]);

  const handleToggleRightDrawer = useCallback(() => {
    markInteraction();
    if (onToggleRightDrawer) {
      onToggleRightDrawer();
    } else {
      setInternalRightDrawerOpen((value) => !value);
    }
  }, [markInteraction, onToggleRightDrawer]);

  useEffect(() => {
    const previous = document.body.style.cursor;
    return () => {
      document.body.style.cursor = previous;
    };
  }, []);

  const setCursor = useCallback((cursor: string) => {
    document.body.style.cursor = cursor;
  }, []);

  const [bounds, setBounds] = useState<WardrobeBounds>(FALLBACK_BOUNDS);
  const handleMeasured = useCallback((next: WardrobeBounds) => setBounds(next), []);

  const hanging = useMemo(() => products.slice(0, 4), [products]);
  const folded = useMemo(() => products.slice(4, 8), [products]);

  const hangingPositions = useMemo<[number, number, number][]>(
    () =>
      hanging.map((_, index) => [
        (index - (hanging.length - 1) / 2) * 0.66,
        0,
        -0.27,
      ]),
    [hanging]
  );

  const foldedPositions = useMemo<[number, number, number][]>(
    () =>
      folded.map((_, index) => [
        (index - (folded.length - 1) / 2) * 0.42,
        0.705,
        0.18,
      ]),
    [folded]
  );

  const isInspecting = open || leftDrawerOpen || rightDrawerOpen || Boolean(selectedId);

  return (
    <Canvas
      dpr={[1, 1.5]}
      frameloop={active ? 'always' : 'demand'}
      gl={{ antialias: true, powerPreference: 'default' }}
      // Disable captured window scroll debounce in useMeasure: EditorialLooksScroll runs a
      // continuous 60fps scrollLeft loop that would otherwise reset R3F's 50ms debounce forever.
      resize={{ scroll: false, debounce: { scroll: 0, resize: 0 } }}
      camera={{ position: [1.8, 2.0, 8], fov: 40, near: 0.1, far: 80 }}
      fallback={
        <div className="flex h-full items-center justify-center bg-[#efe8dc] px-6 text-center" role="alert">
          <p className="text-xs text-[#7b7061]">3D preview is unavailable in this browser.</p>
        </div>
      }
      onCreated={({ gl }) => {
        if (!gl || !gl.getContext()) {
          onError(new Error('WebGL could not be initialized in this browser.'));
        }
      }}
    >
      <CanvasLifecycle active={active} onReady={onReady} onError={onError} />
      <StudioEnvironment />
      <color attach="background" args={[WALL]} />
      <fog attach="fog" args={[WALL, 15, 40]} />
      <CameraRig bounds={bounds} topInset={topInset} bottomInset={bottomInset} />

      <ambientLight intensity={0.86} color="#fff5e6" />
      <directionalLight position={[4.5, 6, 5]} intensity={1.72} color="#fff0dc" />
      <directionalLight position={[-5, 3.5, 2.5]} intensity={0.68} color="#e9eeff" />
      <pointLight position={[0, 2.7, 0.35]} intensity={5.5} distance={4.6} color="#ffdfb0" />
      <pointLight position={[-1.35, 2.55, 0.25]} intensity={1.6} distance={3} color="#fff0cf" />
      <pointLight position={[1.35, 2.55, 0.25]} intensity={1.6} distance={3} color="#fff0cf" />

      <group position={[0, 0, 0]}>
        <WardrobeShell
          open={open}
          onToggleOpen={handleToggleDoors}
          leftDrawerOpen={leftDrawerOpen}
          onToggleLeftDrawer={handleToggleLeftDrawer}
          rightDrawerOpen={rightDrawerOpen}
          onToggleRightDrawer={handleToggleRightDrawer}
          setCursor={setCursor}
          onHoverInteractive={handleHoverInteractive}
          onMeasured={handleMeasured}
          woodTexture={WALNUT_GRAIN_TEXTURE}
        />
        {hanging.map((product, index) => (
          <HangingGarment
            key={product.id}
            product={product}
            index={index}
            position={hangingPositions[index]}
            selected={selectedId === product.id}
            onSelect={onSelect}
            onHover={onHover}
            setCursor={setCursor}
            onHoverInteractive={handleHoverInteractive}
            onInteract={markInteraction}
          />
        ))}
        {folded.map((product, index) => (
          <FoldedGarment
            key={product.id}
            product={product}
            index={index + 4}
            position={foldedPositions[index]}
            selected={selectedId === product.id}
            onSelect={onSelect}
            onHover={onHover}
            setCursor={setCursor}
            onHoverInteractive={handleHoverInteractive}
            onInteract={markInteraction}
          />
        ))}
      </group>

      {!reducedMotion && (
        <Sparkles
          count={26}
          scale={[2.7, 2.4, 1]}
          position={[0, 1.75, 0.05]}
          size={1.4}
          speed={0.18}
          opacity={0.28}
          color="#fff1d6"
        />
      )}

      {/* Gallery floor and rug */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <planeGeometry args={[120, 120]} />
        <meshStandardMaterial color={FLOOR} roughness={0.96} metalness={0} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 1.15]}>
        <circleGeometry args={[2.75, 64]} />
        <meshStandardMaterial color="#ddd2c2" roughness={1} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 1.15]}>
        <ringGeometry args={[2.58, 2.62, 64]} />
        <meshStandardMaterial color="#c9b99f" roughness={0.9} />
      </mesh>

      <ContactShadows
        position={[0, 0.012, 0.2]}
        opacity={0.47}
        scale={9}
        resolution={192}
        smooth={false}
        blur={2.2}
        far={4}
        frames={1}
        color="#6d5f4d"
      />

      <ShowcaseOrbitController
        active={active}
        reducedMotion={reducedMotion}
        isInspecting={isInspecting}
        isHoveringInteractiveRef={isHoverInteractiveRef}
        lastInteractionAtRef={lastInteractionAtRef}
        onAutoRotateChange={onAutoRotateChange}
      />
    </Canvas>
  );
}

export default WardrobeScene;
