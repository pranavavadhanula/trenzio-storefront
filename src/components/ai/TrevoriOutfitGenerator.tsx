import React, { useEffect, useState } from 'react';
import { generateCuratedOutfit } from '../../services/aiEngine';
import { AIOutfitRecommendation } from '../../types';
import { useShop } from '../../context/ShopContext';
import { TrevoriOutfitBuilderCard } from './TrevoriOutfitBuilderCard';
import { Sparkles } from 'lucide-react';

interface TrevoriOutfitGeneratorProps {
  onSelectOutfit?: (outfit: AIOutfitRecommendation) => void;
  compact?: boolean;
}

const OCCASIONS = [
  { label: 'College Party', budget: 3000 },
  { label: 'Date Night', budget: 3500 },
  { label: 'Streetwear Daily', budget: 2500 },
  { label: 'Classy Evening', budget: 4000 },
  { label: 'Under ₹1,500 Edit', budget: 1500 },
];

export const TrevoriOutfitGenerator: React.FC<TrevoriOutfitGeneratorProps> = ({
  onSelectOutfit,
  compact = false,
}) => {
  const { products } = useShop();

  const [occasion, setOccasion] = useState<string>('College Party');
  const [budget, setBudget] = useState<number>(3000);
  const [gender, setGender] = useState<'Men' | 'Women' | 'Unisex'>('Unisex');
  const [outfit, setOutfit] = useState<AIOutfitRecommendation>(() =>
    generateCuratedOutfit({ occasion: 'College Party', budget: 3000, gender: 'Unisex' })
  );

  // Re-evaluate starter outfit once live catalog finishes hydrating
  useEffect(() => {
    const generated = generateCuratedOutfit({ occasion, budget, gender });
    setOutfit(generated);
  }, [products.length]);

  const handleGenerate = (selectedOccasion = occasion, selectedBudget = budget, selectedGender = gender) => {
    const generated = generateCuratedOutfit({
      occasion: selectedOccasion,
      budget: selectedBudget,
      gender: selectedGender,
    });
    setOutfit(generated);
    onSelectOutfit?.(generated);
  };

  return (
    <div className={`bg-white border border-[#DDD8CE] rounded-2xl p-4 sm:p-6 shadow-sm ${compact ? 'text-xs' : ''}`}>
      <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-sans font-bold text-sm text-[#171717]">
              Trevori Outfit Builder
            </h3>
            <p className="text-[11px] text-[#706B64]">
              Swap individual items, customize sizes & verify live budget fit
            </p>
          </div>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-[#EFF6FF] text-[10px] text-[#2563EB] font-bold border border-blue-200/70">
          Live Inventory
        </span>
      </div>

      {/* Controls */}
      <div className="space-y-3 mb-5">
        <div>
          <label className="block text-[11px] uppercase tracking-wider text-[#706B64] font-bold mb-1.5">
            Select Occasion
          </label>
          <div className="flex flex-wrap gap-1.5">
            {OCCASIONS.map((occ) => (
              <button
                key={occ.label}
                type="button"
                onClick={() => {
                  setOccasion(occ.label);
                  setBudget(occ.budget);
                  handleGenerate(occ.label, occ.budget, gender);
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                  occasion === occ.label
                    ? 'bg-[#171717] text-white shadow-sm'
                    : 'bg-[#F4F1EA] text-[#171717] hover:bg-[#DDD8CE]'
                }`}
              >
                {occ.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-[#706B64] font-medium">Budget Target</span>
            <span className="font-bold text-[#171717] font-mono text-sm">
              ₹{budget.toLocaleString('en-IN')}
            </span>
          </div>
          <input
            type="range"
            min="1000"
            max="10000"
            step="250"
            value={budget}
            onChange={(e) => {
              const val = Number(e.target.value);
              setBudget(val);
              handleGenerate(occasion, val, gender);
            }}
            className="w-full accent-[#2563EB] cursor-pointer"
          />
          <div className="flex justify-between text-[10px] text-[#706B64] font-mono mt-0.5">
            <span>₹1,000</span>
            <span>₹5,000</span>
            <span>₹10,000</span>
          </div>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <span className="text-[11px] text-[#706B64] uppercase tracking-wider">Fit For:</span>
          {(['Unisex', 'Men', 'Women'] as const).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => {
                setGender(g);
                handleGenerate(occasion, budget, g);
              }}
              className={`px-2.5 py-1 text-xs rounded-lg transition-all cursor-pointer ${
                gender === g
                  ? 'bg-[#EFF6FF] text-[#2563EB] font-bold'
                  : 'text-[#706B64] hover:text-[#171717]'
              }`}
            >
              {g}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Slot-Based Outfit Card */}
      <TrevoriOutfitBuilderCard outfit={outfit} onUpdateOutfit={setOutfit} />
    </div>
  );
};
