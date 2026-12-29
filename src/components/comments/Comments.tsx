import { StarIcon } from "@/utils/icons";
import Image from "next/image";
import React from "react";

const RATING_STAR_KEYS = ["a", "b", "c", "d", "e"] as const;

type PropsCommentsType = {
  name: string;
  img: string;
  rating: number;
  comment: string;
  date: string | number;
};

// React Compiler handles memoization automatically
function Comments({ date, name, img, rating, comment }: PropsCommentsType) {
  return (
    <div className="glass my-4 rounded-xl p-4 transition-all duration-300 ease-in-out hover:-translate-y-0.5 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <div className="flex flex-col sm:flex-row gap-4 items-center">
        <div className="ms-2 relative w-12 h-12">
          <Image src={img} alt={name} fill className="rounded-full object-cover" sizes="48px" />
        </div>
        <div className="flex-1 flex flex-col gap-2">
          <h4 className="text-sm font-semibold">{name}</h4>
          <div className="flex gap-1">
            {RATING_STAR_KEYS.map((k, i) => (
              <StarIcon key={k} color={i < rating ? "#ECC94B" : "#D1D5DB"} />
            ))}
          </div>
          <p className="text-sm text-muted-foreground">{date}</p>
          <p className="text-base">{comment}</p>
        </div>
      </div>
    </div>
  );
}

export default Comments;
